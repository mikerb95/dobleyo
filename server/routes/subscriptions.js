import { Router } from 'express';
import crypto from 'crypto';
import { body, validationResult } from 'express-validator';
import { logger } from '../logger.js';
import { query } from '../db.js';
import { authenticateToken, optionalAuth } from '../auth.js';
import { logAudit } from '../services/audit.js';
import {
  getAcceptanceTokens,
  createCardPaymentSource,
  chargePaymentSource,
  getTransaction,
  wompiConfig,
  verifyEventSignature,
} from '../services/wompi.js';
import { applyPaymentTransaction } from '../services/orderPayments.js';
import { epaycoConfig, createCardCustomer, chargeCardCustomer } from '../services/epayco.js';
import { activePaymentProvider } from '../utils/paymentProvider.js';
import { notifySubscriptionChargeFailed } from '../services/alerts.js';
import {
  sendOrderConfirmationEmail,
  sendSubscriptionChargeFailedEmail,
  sendSubscriptionCancelledEmail,
} from '../services/email.js';

export const subscriptionsRouter = Router();

const DEFAULT_DISCOUNT = parseInt(process.env.SUBSCRIPTION_DISCOUNT_PERCENT || '10', 10);
const CRON_SECRET = process.env.SUBSCRIPTIONS_CRON_SECRET || '';
const MAX_FAILED_ATTEMPTS = 3;
const SITE_URL = process.env.SITE_BASE_URL || 'https://dobleyo.cafe';

// Pasarela de una suscripción: las anteriores al cambio (sin columna) son de Wompi.
const providerOf = (sub) => sub.payment_provider || 'wompi';

// ─── Helpers ────────────────────────────────────────────────────────────────

const genRef = (prefix) =>
  `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}`.toUpperCase();

function addDaysISO(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

// Crea el pedido (customer_orders) cuando un cobro queda APROBADO. Idempotente.
async function finalizeApprovedCharge(sub, charge, tx) {
  // Idempotencia: si el cobro ya tiene pedido, no duplicar.
  if (charge.order_id) return charge.order_id;
  // 'wompi_subscription' es el marcador histórico de "pedido de suscripción" en
  // customer_orders.payment_method; se conserva también para los cobros de ePayco.

  const prodImg = await query('SELECT image_url FROM products WHERE id = ?', [sub.product_id]);
  const image = prodImg.rows[0]?.image_url ?? null;
  const variantLabel = [sub.variant_size, sub.variant_grind].filter(Boolean).join(' · ');
  const productName = variantLabel ? `${sub.product_name} (${variantLabel})` : sub.product_name;

  const orderRes = await query(
    `INSERT INTO customer_orders
       (reference, status, customer_name, customer_email, customer_phone,
        shipping_address, shipping_city, shipping_department, shipping_zip,
        subtotal_cop, shipping_cop, total_cop, payment_method, payment_transaction_id,
        notes, user_id, lang, created_at, updated_at)
     VALUES (?, 'paid', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 'wompi_subscription', ?, ?, ?, ?, datetime('now'), datetime('now'))`,
    [charge.reference, sub.customer_name, sub.customer_email, sub.customer_phone ?? null,
     sub.shipping_address, sub.shipping_city, sub.shipping_department ?? null, sub.shipping_zip ?? null,
     sub.amount_cop, sub.amount_cop, tx?.id ?? null,
     `Suscripción ${sub.reference} · cada ${sub.frequency_days} días`, sub.user_id ?? null,
     sub.lang === 'en' ? 'en' : null]
  );
  const orderId = Number(orderRes.lastInsertRowid);

  await query(
    `INSERT INTO customer_order_items
       (order_id, product_id, product_name, product_image, unit_price_cop, quantity, subtotal_cop)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [orderId, sub.product_id, productName, image, sub.unit_price_cop, sub.quantity, sub.amount_cop]
  );

  await query(
    `UPDATE subscription_charges
       SET status='APPROVED', order_id=?, wompi_transaction_id=?, updated_at=datetime('now')
     WHERE id=?`,
    [orderId, tx?.id ?? charge.wompi_transaction_id ?? null, charge.id]
  );

  await query(
    `UPDATE subscriptions
       SET status='active', last_charged_at=datetime('now'),
           charge_count = charge_count + 1, failed_attempts = 0,
           next_billing_date = ?, updated_at = datetime('now')
     WHERE id = ?`,
    [addDaysISO(sub.frequency_days), sub.id]
  );

  // Confirmación al cliente. Si falla, refresh-all (shipping.js) la reintenta porque
  // la orden queda 'paid' con confirmation_email_sent_at NULL.
  sendOrderConfirmationEmail(sub.customer_email, sub.customer_name, {
    orderId: charge.reference,
    date: new Date().toISOString(),
    items: [{ name: productName, quantity: sub.quantity, price: sub.unit_price_cop }],
    subtotal: sub.amount_cop,
    shipping: 0,
    total: sub.amount_cop,
    shippingAddress: `${sub.shipping_address}, ${sub.shipping_city}`,
    paymentMethod: 'wompi_subscription',
    lang: sub.lang,
  }).then((r) => {
    if (!r.success) throw r.error ?? new Error('Envío rechazado');
    return query(`UPDATE customer_orders SET confirmation_email_sent_at = datetime('now') WHERE id = ?`, [orderId]);
  }).catch((err) => logger.error({ err, reference: charge.reference }, '[subscriptions] Error enviando confirmación del cobro'));

  return orderId;
}

async function markChargeFailed(sub, charge, status) {
  await query(
    `UPDATE subscription_charges SET status=?, updated_at=datetime('now') WHERE id=?`,
    [status, charge.id]
  );
  const failed = (sub.failed_attempts ?? 0) + 1;
  const newStatus = failed >= MAX_FAILED_ATTEMPTS ? 'payment_failed' : sub.status;
  await query(
    `UPDATE subscriptions SET failed_attempts=?, status=?, updated_at=datetime('now') WHERE id=?`,
    [failed, newStatus, sub.id]
  );

  notifySubscriptionChargeFailed({
    subscriptionRef: sub.reference,
    customerEmail:  sub.customer_email,
    amount:         sub.amount_cop,
    status,
    failedAttempts: failed,
    suspended:      newStatus === 'payment_failed',
  });

  sendSubscriptionChargeFailedEmail(sub.customer_email, sub.customer_name, {
    reference:      sub.reference,
    amount:         sub.amount_cop,
    failedAttempts: failed,
    suspended:      newStatus === 'payment_failed',
    lang:           sub.lang,
  }).catch((err) => logger.error({ err, reference: sub.reference }, '[subscriptions] Error enviando aviso de cobro fallido'));
}

// Ejecuta un cobro contra la fuente de pago y procesa el resultado.
async function runCharge(sub) {
  const reference = genRef('SUBC');
  const chargeRes = await query(
    `INSERT INTO subscription_charges (subscription_id, reference, amount_cop, status, created_at)
     VALUES (?, ?, ?, 'PENDING', datetime('now'))`,
    [sub.id, reference, sub.amount_cop]
  );
  const charge = { id: Number(chargeRes.lastInsertRowid), reference, order_id: null, wompi_transaction_id: null };

  try {
    // Cada suscripción se cobra con la pasarela con la que registró su tarjeta.
    // Las dos devuelven la transacción con la misma forma ({ id, status }).
    const tx = providerOf(sub) === 'epayco'
      ? await chargeCardCustomer({
        tokenCard: sub.epayco_token_card,
        customerId: sub.epayco_customer_id,
        docType: sub.customer_document_type,
        docNumber: sub.customer_document_number,
        fullName: sub.customer_name,
        email: sub.customer_email,
        city: sub.shipping_city,
        address: sub.shipping_address,
        phone: sub.customer_phone,
        reference,
        description: `Suscripción ${sub.reference}: ${sub.quantity} x ${sub.product_name}`,
        amountCop: sub.amount_cop,
        ip: sub.customer_ip,
        responseUrl: `${SITE_URL}/suscripcion`,
        confirmationUrl: `${SITE_URL}/api/orders/epayco/confirmation`,
      })
      : await chargePaymentSource({
        amountCents: sub.amount_cop * 100,
        customerEmail: sub.customer_email,
        reference,
        paymentSourceId: sub.wompi_payment_source_id,
      });
    await query(`UPDATE subscription_charges SET wompi_transaction_id=?, status=?, updated_at=datetime('now') WHERE id=?`,
      [tx.id, tx.status || 'PENDING', charge.id]);
    charge.wompi_transaction_id = tx.id;

    if (tx.status === 'APPROVED') {
      await finalizeApprovedCharge(sub, charge, tx);
      return { status: 'APPROVED', reference, transactionId: tx.id };
    }
    if (['DECLINED', 'ERROR', 'VOIDED'].includes(tx.status)) {
      await markChargeFailed(sub, charge, tx.status);
      return { status: tx.status, reference, transactionId: tx.id };
    }
    // PENDING → el webhook lo finaliza.
    return { status: 'PENDING', reference, transactionId: tx.id };
  } catch (err) {
    logger.error({ err, sub: sub.id }, '[subscriptions] Error al cobrar');
    await markChargeFailed(sub, charge, 'ERROR');
    return { status: 'ERROR', reference, error: err.message };
  }
}

// ─── GET /api/subscriptions/acceptance ──────────────────────────────────────
// Público: pasarela activa y datos para tokenizar la tarjeta en el navegador.
// Wompi además exige los tokens de aceptación de su reglamento.
subscriptionsRouter.get('/acceptance', async (_req, res) => {
  const provider = activePaymentProvider();

  if (provider === 'epayco') {
    if (!epaycoConfig.configured) {
      return res.status(503).json({ success: false, error: 'Pagos no configurados' });
    }
    return res.json({
      success: true,
      data: {
        provider,
        public_key: epaycoConfig.publicKey,
        discount_percent: DEFAULT_DISCOUNT,
      },
    });
  }

  if (!wompiConfig.configured) {
    return res.status(503).json({ success: false, error: 'Pagos no configurados' });
  }
  try {
    const tokens = await getAcceptanceTokens();
    res.json({
      success: true,
      data: {
        provider,
        ...tokens,
        public_key: wompiConfig.publicKey,
        api_base: wompiConfig.apiBase,
        discount_percent: DEFAULT_DISCOUNT,
      },
    });
  } catch (err) {
    logger.error({ err }, '[GET /api/subscriptions/acceptance]');
    res.status(502).json({ success: false, error: 'No se pudieron obtener los tokens de aceptación' });
  }
});

// ─── POST /api/subscriptions ────────────────────────────────────────────────
// Crea la suscripción: fuente de pago + primer cobro.
subscriptionsRouter.post('/',
  optionalAuth,
  [
    body('productId').trim().notEmpty().withMessage('Producto requerido'),
    body('quantity').isInt({ min: 1, max: 20 }).withMessage('Cantidad inválida'),
    body('frequencyDays').isIn([15, 30, '15', '30']).withMessage('Frecuencia inválida (15 o 30)'),
    body('customerName').trim().notEmpty().withMessage('Nombre requerido'),
    body('customerEmail').isEmail().withMessage('Correo inválido'),
    body('shippingAddress').trim().notEmpty().withMessage('Dirección requerida'),
    body('shippingCity').trim().notEmpty().withMessage('Ciudad requerida'),
    body('cardToken').trim().notEmpty().withMessage('Token de tarjeta requerido'),
    // Solo Wompi: tokens de aceptación de su reglamento (se exigen más abajo).
    body('acceptanceToken').optional({ values: 'falsy' }).trim(),
    body('acceptPersonalAuth').optional({ values: 'falsy' }).trim(),
    // Solo ePayco: documento del titular, obligatorio en cada cobro (se exige más abajo).
    body('customerDocumentType').optional({ values: 'falsy' }).isIn(['CC', 'CE', 'NI', 'TI', 'PA']).withMessage('Tipo de documento inválido'),
    body('customerDocumentNumber').optional({ values: 'falsy' }).trim().matches(/^[0-9A-Za-z-]{4,25}$/).withMessage('Número de documento inválido'),
    // Idioma del sitio donde se suscribió: el de sus correos y sus pedidos.
    body('lang').optional({ values: 'falsy' }).isIn(['es', 'en']),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ success: false, errors: errors.array() });
    }
    const provider = activePaymentProvider();
    const isEpayco = provider === 'epayco';
    if (isEpayco ? !epaycoConfig.configured : !wompiConfig.configured) {
      return res.status(503).json({ success: false, error: 'Pagos no configurados' });
    }

    try {
      const {
        productId, variantId, quantity, frequencyDays,
        customerName, customerEmail, customerPhone,
        shippingAddress, shippingCity, shippingDepartment, shippingZip,
        cardToken, acceptanceToken, acceptPersonalAuth,
        customerDocumentType, customerDocumentNumber,
      } = req.body;

      if (isEpayco && !customerDocumentNumber) {
        return res.status(422).json({ success: false, error: 'Número de documento requerido' });
      }
      if (!isEpayco && (!acceptanceToken || !acceptPersonalAuth)) {
        return res.status(422).json({ success: false, error: 'Autorización de datos requerida' });
      }

      const freq = parseInt(frequencyDays, 10);
      const qty = parseInt(quantity, 10);
      const subLang = req.body.lang === 'en' ? 'en' : null; // NULL = español

      // Precio base (producto o variante) — la fuente de verdad es la BD.
      const prod = await query(
        'SELECT id, name, price FROM products WHERE id = ? AND is_active = 1 AND category = ?',
        [productId, 'cafe']
      );
      if (!prod.rows.length) {
        return res.status(404).json({ success: false, error: 'Café no disponible para suscripción' });
      }
      let unitPrice = Number(prod.rows[0].price);
      let variantSize = null;
      let variantGrind = null;
      if (variantId) {
        const v = await query(
          'SELECT price_cop, size_label, grind_label FROM product_variants WHERE id = ? AND product_id = ? AND is_active = 1',
          [variantId, productId]
        );
        if (v.rows.length) {
          unitPrice = Number(v.rows[0].price_cop);
          variantSize = v.rows[0].size_label;
          variantGrind = v.rows[0].grind_label;
        }
      }

      const subtotal = unitPrice * qty;
      const amount = Math.round((subtotal * (100 - DEFAULT_DISCOUNT)) / 100);

      // 1) Tarjeta guardada en la pasarela: fuente de pago (Wompi) o cliente con
      //    la tarjeta tokenizada (ePayco).
      let paymentSourceId = null;
      let epaycoCustomerId = null;
      const customerIp = req.ip || null;
      if (isEpayco) {
        try {
          epaycoCustomerId = await createCardCustomer({
            tokenCard: cardToken,
            fullName: customerName,
            email: customerEmail,
            city: shippingCity,
            address: shippingAddress,
            phone: customerPhone,
            ip: customerIp,
          });
        } catch (err) {
          logger.error({ err: err.message, body: err.body }, '[POST /api/subscriptions] ePayco no registró la tarjeta');
          return res.status(502).json({ success: false, error: 'No se pudo registrar la tarjeta' });
        }
      } else {
        const paymentSource = await createCardPaymentSource({
          cardToken, customerEmail, acceptanceToken, acceptPersonalAuth,
        });
        if (!paymentSource?.id) {
          return res.status(502).json({ success: false, error: 'No se pudo registrar la tarjeta' });
        }
        paymentSourceId = paymentSource.id;
      }
      const docType = customerDocumentNumber ? (customerDocumentType || 'CC') : null;

      // 2) Guardar suscripción
      const reference = genRef('SUB');
      const subRes = await query(
        `INSERT INTO subscriptions
          (reference, user_id, product_id, product_name, variant_size, variant_grind, quantity,
           frequency_days, unit_price_cop, discount_percent, amount_cop,
           customer_name, customer_email, customer_phone,
           shipping_address, shipping_city, shipping_department, shipping_zip,
           wompi_payment_source_id, payment_provider, epayco_customer_id, epayco_token_card,
           customer_document_type, customer_document_number, customer_ip, lang, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_auth', datetime('now'))`,
        [reference, req.user?.id ?? null, productId, prod.rows[0].name, variantSize, variantGrind, qty,
         freq, unitPrice, DEFAULT_DISCOUNT, amount,
         customerName, customerEmail, customerPhone ?? null,
         shippingAddress, shippingCity, shippingDepartment ?? null, shippingZip ?? null,
         paymentSourceId, provider, epaycoCustomerId, isEpayco ? cardToken : null,
         docType, customerDocumentNumber || null, customerIp, subLang]
      );
      const subId = Number(subRes.lastInsertRowid);
      const sub = {
        id: subId, reference, user_id: req.user?.id ?? null,
        product_id: productId, product_name: prod.rows[0].name,
        variant_size: variantSize, variant_grind: variantGrind, quantity: qty,
        frequency_days: freq, unit_price_cop: unitPrice, amount_cop: amount,
        customer_name: customerName, customer_email: customerEmail, customer_phone: customerPhone ?? null,
        shipping_address: shippingAddress, shipping_city: shippingCity,
        shipping_department: shippingDepartment ?? null, shipping_zip: shippingZip ?? null,
        wompi_payment_source_id: paymentSourceId, payment_provider: provider,
        epayco_customer_id: epaycoCustomerId, epayco_token_card: isEpayco ? cardToken : null,
        customer_document_type: docType, customer_document_number: customerDocumentNumber || null,
        customer_ip: customerIp, lang: subLang, status: 'pending_auth', failed_attempts: 0,
      };

      // 3) Primer cobro
      const result = await runCharge(sub);

      await logAudit(req.user?.id ?? null, 'create', 'subscription', subId, { reference, amount, freq });

      res.status(201).json({
        success: true,
        data: { reference, amount_cop: amount, frequency_days: freq, charge: result },
      });
    } catch (err) {
      logger.error({ err }, '[POST /api/subscriptions]');
      res.status(500).json({ success: false, error: 'Error al crear la suscripción' });
    }
  }
);

// ─── POST /api/subscriptions/run-billing ────────────────────────────────────
// Disparado por un scheduler externo. Protegido por secreto. Cobra las vencidas.
subscriptionsRouter.post('/run-billing', async (req, res) => {
  if (!CRON_SECRET) {
    return res.status(503).json({ success: false, error: 'Billing no configurado (falta SUBSCRIPTIONS_CRON_SECRET)' });
  }
  // Solo por cabecera: un secreto en la URL queda en logs y en el historial del proxy.
  const provided = req.get('x-cron-secret');
  const a = Buffer.from(String(provided || ''));
  const b = Buffer.from(CRON_SECRET);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ success: false, error: 'No autorizado' });
  }

  try {
    const { rows } = await query(
      `SELECT * FROM subscriptions
       WHERE status = 'active'
         AND (wompi_payment_source_id IS NOT NULL
              OR (payment_provider = 'epayco' AND epayco_customer_id IS NOT NULL))
         AND next_billing_date IS NOT NULL AND next_billing_date <= date('now')
       ORDER BY next_billing_date ASC
       LIMIT 100`
    );

    const summary = { processed: 0, approved: 0, pending: 0, failed: 0 };
    for (const sub of rows) {
      const r = await runCharge(sub);
      summary.processed++;
      if (r.status === 'APPROVED') summary.approved++;
      else if (r.status === 'PENDING') summary.pending++;
      else summary.failed++;
    }
    res.json({ success: true, data: summary });
  } catch (err) {
    logger.error({ err }, '[POST /api/subscriptions/run-billing]');
    res.status(500).json({ success: false, error: 'Error al procesar cobros' });
  }
});

// Aplica una transacción de la pasarela (Wompi o ePayco, misma forma) a su
// cobro de suscripción (PENDING → APPROVED/DECLINED). Devuelve false si la
// transacción no es de una suscripción. La llaman este webhook, el de pedidos y
// la confirmación de ePayco (orders.js): Wompi admite una sola URL de eventos
// por ambiente, así que cualquiera debe servir para todo.
export async function handleSubscriptionTransaction(tx) {
  if (!tx?.id) return false;

  const { rows } = await query(
    `SELECT c.*, s.frequency_days, s.amount_cop AS sub_amount, s.id AS sub_id
     FROM subscription_charges c JOIN subscriptions s ON s.id = c.subscription_id
     WHERE c.wompi_transaction_id = ? OR c.reference = ?`,
    [tx.id, tx.reference ?? null]
  );
  if (!rows?.length) return false;
  const charge = rows[0];
  if (charge.status === 'APPROVED') return true; // idempotente

  const subRows = await query('SELECT * FROM subscriptions WHERE id = ?', [charge.subscription_id]);
  const sub = subRows.rows[0];
  if (!sub) return true;

  if (tx.status === 'APPROVED') {
    await finalizeApprovedCharge(sub, charge, tx);
  } else if (['DECLINED', 'ERROR', 'VOIDED'].includes(tx.status)) {
    await markChargeFailed(sub, charge, tx.status);
  }
  return true;
}

// ─── POST /api/subscriptions/wompi/webhook ──────────────────────────────────
// Misma lógica que POST /api/orders/wompi/webhook: si la transacción no es de
// una suscripción, se trata como el pago de un pedido.
subscriptionsRouter.post('/wompi/webhook', async (req, res) => {
  try {
    const event = req.body;
    if (process.env.NODE_ENV === 'production' && !verifyEventSignature(event)) {
      return res.status(401).json({ success: false, error: 'Firma inválida' });
    }
    const tx = event?.data?.transaction;
    if (!tx?.id) return res.json({ success: true });

    const handled = await handleSubscriptionTransaction(tx);
    if (!handled && event?.event === 'transaction.updated' && tx.reference) {
      await applyPaymentTransaction(tx, 'wompi-webhook');
    }
    res.json({ success: true });
  } catch (err) {
    logger.error({ err }, '[subscriptions webhook]');
    res.status(500).json({ success: false, error: 'Error procesando evento' });
  }
});

// ─── GET /api/subscriptions/me ──────────────────────────────────────────────
subscriptionsRouter.get('/me', authenticateToken, async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT reference, product_name, variant_size, variant_grind, quantity, frequency_days,
              amount_cop, status, next_billing_date, charge_count, created_at
       FROM subscriptions WHERE user_id = ? ORDER BY created_at DESC`,
      [req.user.id]
    );
    res.json({ success: true, data: rows });
  } catch (err) {
    logger.error({ err }, '[GET /api/subscriptions/me]');
    res.status(500).json({ success: false, error: 'Error al cargar suscripciones' });
  }
});

// ─── POST /api/subscriptions/:reference/cancel ──────────────────────────────
subscriptionsRouter.post('/:reference/cancel', optionalAuth, async (req, res) => {
  try {
    const { reference } = req.params;
    const { email } = req.body;
    const { rows } = await query('SELECT * FROM subscriptions WHERE reference = ?', [reference]);
    if (!rows.length) return res.status(404).json({ success: false, error: 'Suscripción no encontrada' });
    const sub = rows[0];

    // Autorización: dueño autenticado o coincidencia de email.
    const isOwner = req.user && sub.user_id === req.user.id;
    const emailMatches = email && email.toLowerCase() === sub.customer_email.toLowerCase();
    if (!isOwner && !emailMatches) {
      return res.status(403).json({ success: false, error: 'No autorizado para cancelar esta suscripción' });
    }
    if (sub.status === 'cancelled') {
      return res.json({ success: true, data: { reference, status: 'cancelled' } });
    }

    await query(
      `UPDATE subscriptions SET status='cancelled', cancelled_at=datetime('now'), updated_at=datetime('now') WHERE id=?`,
      [sub.id]
    );
    await logAudit(req.user?.id ?? null, 'cancel', 'subscription', sub.id, { reference });
    sendSubscriptionCancelledEmail(sub.customer_email, sub.customer_name, { reference, productName: sub.product_name, lang: sub.lang })
      .catch((err) => logger.error({ err, reference }, '[subscriptions] Error enviando confirmación de cancelación'));
    res.json({ success: true, data: { reference, status: 'cancelled' } });
  } catch (err) {
    logger.error({ err }, '[POST /api/subscriptions/:reference/cancel]');
    res.status(500).json({ success: false, error: 'Error al cancelar la suscripción' });
  }
});
