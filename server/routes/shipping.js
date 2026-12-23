import { Router } from 'express';
import crypto from 'crypto';
import { body, query as queryValidator, validationResult } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { logger } from '../logger.js';
import { query } from '../db.js';
import { authenticateToken, requireRole } from '../auth.js';
import { logAudit, logSystemAudit } from '../services/audit.js';
import { sendShippingNotificationEmail, sendShippingIssueEmail } from '../services/email.js';
import { sendConfirmationEmailForOrder, reconcilePendingPayments } from '../services/orderPayments.js';
import { notifyShippingIssue } from '../services/alerts.js';
import {
    notifyShipmentDelivered,
    retryDeliveredEmails,
    custodySummary,
    listDeliveries,
    withCustody,
    recordReceipt,
    ReceiptError,
} from '../services/shipmentTracking.js';
import { custodyOf, journeyStage, sortEventsDesc, toIsoDate } from '../utils/shipmentJourney.js';
import { trackingPageUrl } from '../utils/trackingLink.js';
import { runInBackground } from '../utils/background.js';
import {
    FREE_SHIPPING_FROM_COP,
    FLAT_SHIPPING_COP,
    packageWeightKg,
    quoteCheckoutShipping,
    signQuote,
    carrierFromQuote,
} from '../services/checkoutShipping.js';
import { findMunicipality } from '../utils/coLocations.js';
import {
    quoteShipping,
    createSending,
    getSendings,
    getTracking,
    cancelSending,
    getLocations,
    registerWebhook,
    healthCheck as mipaqueteHealthCheck,
    resolveDaneCode,
    computePackageFromOrder,
    findSendingByReference,
    MP_PAYMENT_TYPE_PREPAID,
    MP_PAYMENT_TYPE_COD,
    MipaqueteError,
    MipaqueteConfigError,
} from '../services/mipaquete.js';
import {
    isInterConfigured,
    quoteInter,
    createInterAdmission,
    getInterGuidePdf,
    getInterStatuses,
    requestInterPickup,
    generateInterManifest,
    trackingUrlForGuide,
    interStatesToEvents,
    mapInterStatus,
    interHealthCheck,
    InterError,
    InterConfigError,
} from '../services/interrapidisimo.js';
import {
    isEnviaConfigured,
    quoteEnvia,
    parseEnviaCompanyId,
    createEnviaLabel,
    requestEnviaPickup,
    trackEnvia,
    cancelEnviaLabel,
    registerEnviaWebhook,
    enviaEnvironment,
    mapEnviaStatus,
    enviaGuideToEvents,
    enviaHealthCheck,
    EnviaError,
    EnviaConfigError,
} from '../services/envia.js';

export const shippingRouter = Router();

const SITE_URL = process.env.SITE_BASE_URL || 'https://dobleyo.cafe';
const ORIGIN_DANE = process.env.MIPAQUETE_ORIGIN_DANE;
const INTER_ORIGIN_DANE = process.env.INTER_ORIGIN_DANE || ORIGIN_DANE;
const ENVIA_ORIGIN_DANE = process.env.ENVIA_ORIGIN_DANE || ORIGIN_DANE;
const WEBHOOK_TOKEN = process.env.MIPAQUETE_WEBHOOK_TOKEN;
const ENVIA_WEBHOOK_TOKEN = process.env.ENVIA_WEBHOOK_TOKEN;

// Rate limit propio para el webhook público (evita abuso ya que no requiere JWT)
const webhookLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 60,
    standardHeaders: true,
    legacyHeaders: false,
});

// Pedido entregado: guarda la fecha y manda el correo que pide confirmar el
// recibido (server/services/shipmentTracking.js). Corre después de responder,
// con waitUntil; el tracking no falla por un correo. La marca
// delivery_email_sent_at evita duplicados si el webhook y el sondeo detectan la
// entrega a la vez o si el estado oscila.
function notifyDelivered(shipmentId) {
    notifyShipmentDelivered(shipmentId);
}

// Idioma del pedido (customer_orders.lang): el de sus correos y del enlace de
// seguimiento. Los pedidos en USD, anteriores a esa columna, vienen del sitio en inglés.
const orderLang = (order) => (order.lang === 'en' || order.currency === 'USD' ? 'en' : 'es');

// Página de seguimiento del pedido con la clave para confirmar el recibido.
const trackingPageFor = (order) => trackingPageUrl(order.reference, { lang: orderLang(order) });

function handleMipaqueteError(res, err, fallbackMsg) {
    if (err instanceof MipaqueteConfigError || err instanceof InterConfigError || err instanceof EnviaConfigError) {
        logger.error({ err }, '[Shipping] Proveedor de envíos no configurado');
        return res.status(503).json({ success: false, error: 'Servicio de envíos no configurado' });
    }
    if (err instanceof MipaqueteError || err instanceof InterError || err instanceof EnviaError) {
        logger.error({ status: err.status, body: err.body }, `[Shipping] Error ${err.name}`);
        return res.status(err.retriable ? 502 : 422).json({ success: false, error: err.message });
    }
    logger.error({ err }, `[Shipping] ${fallbackMsg}`);
    return res.status(500).json({ success: false, error: fallbackMsg });
}

/**
 * Dirección en una sola línea con barrio e indicaciones, para las APIs que no
 * tienen campos aparte (Mipaquete, Interrapidísimo).
 */
export function addressWithDetails(order) {
    const parts = [order.shipping_address];
    if (order.shipping_neighborhood) parts.push(`Barrio ${order.shipping_neighborhood}`);
    if (order.shipping_reference) parts.push(order.shipping_reference);
    return parts.filter(Boolean).join(', ');
}

/** Comentarios de la guía: referencia del pedido, lo que escriba el admin o la nota del cliente. */
export function guideComments(order, comments) {
    return [`Pedido ${order.reference}`, comments || order.shipping_notes].filter(Boolean).join(' · ');
}

async function getOrderWithItems(orderId) {
    const orderResult = await query(
        `SELECT id, reference, status, currency, customer_name, customer_email, customer_phone,
                customer_document_type, customer_document_number,
                shipping_address, shipping_city, shipping_department, shipping_dane_code, subtotal_cop, payment_method,
                shipping_neighborhood, shipping_reference, shipping_notes,
                quoted_carrier_id, quoted_carrier_name, quoted_eta_days, quoted_shipping_cost_cop, lang
         FROM customer_orders WHERE id = ?`,
        [orderId]
    );
    if (!orderResult.rows.length) return null;
    const order = orderResult.rows[0];

    const itemsResult = await query(
        `SELECT product_id, product_name, quantity, subtotal_cop FROM customer_order_items WHERE order_id = ?`,
        [orderId]
    );
    const items = itemsResult.rows;

    const productIds = [...new Set(items.map((i) => i.product_id))];
    let products = [];
    if (productIds.length) {
        const placeholders = productIds.map(() => '?').join(', ');
        const productsResult = await query(
            `SELECT id, name, weight, weight_unit FROM products WHERE id IN (${placeholders})`,
            productIds
        );
        products = productsResult.rows;
    }

    return { order, items, products };
}

// ─── GET /api/shipping/orders-pending (admin) ──────────────────────────────

// Sin filtrar por moneda: las órdenes USD (Mipaquete no las cubre) también deben
// ser visibles para no perderse del flujo operativo — se despachan por la vía
// manual (POST /:orderId/dispatch-manual) en vez de /create.
shippingRouter.get('/orders-pending', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const { currency } = req.query;
        const result = await query(`
            SELECT o.id, o.reference, o.status, o.customer_name, o.customer_email,
                   o.shipping_city, o.shipping_department, o.total_cop, o.currency,
                   o.payment_method, o.created_at
            FROM customer_orders o
            LEFT JOIN shipments s ON s.order_id = o.id AND s.status NOT IN ('cancelled','error')
            WHERE o.status IN ('paid','processing') AND s.id IS NULL
              AND (? IS NULL OR o.currency = ?)
            ORDER BY o.created_at ASC
            LIMIT 100
        `, [currency || null, currency || null]);
        return res.json({ success: true, data: result.rows });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping/orders-pending] Error:');
        return res.status(500).json({ success: false, error: 'Error al listar pedidos pendientes' });
    }
});

// ─── POST /api/shipping/:orderId/dispatch-manual (admin) ──────────────────
// Fulfillment manual para órdenes fuera de la cobertura de Mipaquete (USD /
// internacional): registra la guía de un transportador externo sin llamar a
// la API de Mipaquete. Igual que /create, deja el registro en `shipments` para
// que el tracking y las notificaciones de despacho funcionen igual.

shippingRouter.post('/:orderId/dispatch-manual',
    authenticateToken, requireRole('admin'),
    [
        body('carrierName').trim().notEmpty().withMessage('Nombre del transportador requerido'),
        body('guideNumber').trim().notEmpty().withMessage('Número de guía requerido'),
        body('trackingUrl').optional().trim().isURL().withMessage('URL de tracking inválida'),
        body('comments').optional().trim(),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const { carrierName, guideNumber, trackingUrl, comments } = req.body;
            const data = await getOrderWithItems(req.params.orderId);
            if (!data) return res.status(404).json({ success: false, error: 'Orden no encontrada' });
            const { order } = data;

            if (!['paid', 'processing'].includes(order.status)) {
                return res.status(422).json({ success: false, error: `La orden está en estado '${order.status}' y no se puede despachar` });
            }

            let shipmentId;
            try {
                const insertResult = await query(
                    `INSERT INTO shipments
                        (order_id, provider, payment_mode, delivery_company_id, delivery_company_name,
                         guide_number, requested_pickup, created_by, status, guide_notified_at)
                     VALUES (?, 'manual', 'prepaid', 'manual', ?, ?, 0, ?, 'in_transit', datetime('now'))
                     RETURNING id`,
                    [order.id, carrierName, guideNumber, req.user.id]
                );
                shipmentId = insertResult.rows[0].id;
            } catch (err) {
                if (String(err.message).includes('UNIQUE')) {
                    return res.status(409).json({ success: false, error: 'Ya existe un envío activo para esta orden' });
                }
                throw err;
            }

            await query(`UPDATE customer_orders SET status = 'shipped' WHERE id = ? AND status NOT IN ('delivered','cancelled','refunded')`, [order.id]);
            await logAudit(req.user.id, 'create', 'shipments', shipmentId, { orderId: order.id, carrierName, guideNumber, manual: true, comments });

            // El botón del correo lleva a la página de seguimiento de DobleYo; la URL
            // de la transportadora (si la escribió el admin) queda solo en el correo.
            runInBackground(sendShippingNotificationEmail(order.customer_email, order.customer_name, {
                reference: order.reference,
                guideNumber,
                deliveryCompanyName: carrierName,
                trackingUrl: trackingUrl || trackingPageFor(order),
                lang: orderLang(order),
                isCod: false,
                collectionValue: 0,
            }), 'el correo de despacho manual');

            return res.status(201).json({ success: true, data: { shipmentId, guideNumber, carrierName } });
        } catch (err) {
            logger.error({ err }, '[POST /api/shipping/:orderId/dispatch-manual] Error:');
            return res.status(500).json({ success: false, error: 'Error al registrar el despacho manual' });
        }
    }
);

// ─── GET /api/shipping/:orderId/suggest (admin) ────────────────────────────
// Prellena el formulario de cotización: peso calculado desde products.weight,
// valor declarado, y resolución de ciudad→DANE (o candidatos si es ambigua).

shippingRouter.get('/:orderId/suggest', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const data = await getOrderWithItems(req.params.orderId);
        if (!data) return res.status(404).json({ success: false, error: 'Orden no encontrada' });
        const { order, items, products } = data;

        const { weightKg, missingWeights, declaredValueCop } = computePackageFromOrder(items, products);
        // Pedidos nuevos traen el DANE desde el checkout; los viejos se resuelven por nombre.
        const dane = order.shipping_dane_code
            ? { code: order.shipping_dane_code }
            : await resolveDaneCode(order.shipping_city, order.shipping_department);

        return res.json({
            success: true,
            data: {
                order,
                weightKg: weightKg || 0.5,
                missingWeights,
                declaredValueCop,
                dane,
            },
        });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping/:orderId/suggest] Error:');
        return res.status(500).json({ success: false, error: 'Error al calcular sugerencia de envío' });
    }
});

// ─── GET /api/shipping/locations?q= (admin) ────────────────────────────────

shippingRouter.get('/locations',
    authenticateToken, requireRole('admin'),
    [queryValidator('q').trim().notEmpty().withMessage('Parámetro q requerido')],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });
        try {
            const result = await query(
                `SELECT location_code, location_name, department_name FROM dane_locations WHERE normalized_key LIKE ? LIMIT 20`,
                [`%${req.query.q.toLowerCase()}%`]
            );
            if (result.rows.length) return res.json({ success: true, data: result.rows });

            // No hay cache: consultar directo a Mipaquete
            const remote = await getLocations(req.query.q);
            const list = Array.isArray(remote) ? remote : (remote?.data || []);
            return res.json({ success: true, data: list });
        } catch (err) {
            return handleMipaqueteError(res, err, 'Error al buscar ubicaciones');
        }
    }
);

// ─── POST /api/shipping/checkout-quote (público) ───────────────────────────
// Costo de envío que verá el cliente en el checkout al elegir la ciudad. Nunca
// falla por Envia: si no hay cotización responde la tarifa fija. El token firmado
// se manda con el pedido para cobrar exactamente este valor.

const checkoutQuoteLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
});

shippingRouter.post('/checkout-quote',
    checkoutQuoteLimiter,
    [
        body('daneCode').matches(/^\d{5}$/).withMessage('Código DANE inválido'),
        body('items').isArray({ min: 1, max: 50 }).withMessage('El carrito está vacío'),
        body('items.*.productId').notEmpty(),
        body('items.*.quantity').isInt({ min: 1, max: 100 }),
        body('paymentMethod').optional().isIn(['wompi', 'cod']),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const { daneCode, items, paymentMethod } = req.body;
            if (!findMunicipality(daneCode)) {
                return res.status(422).json({ success: false, error: 'Ciudad no reconocida' });
            }

            const productIds = [...new Set(items.map((i) => i.productId))];
            const placeholders = productIds.map(() => '?').join(', ');
            const productsResult = await query(
                `SELECT id, price, weight, weight_unit FROM products WHERE id IN (${placeholders}) AND is_active = 1`,
                productIds
            );
            const products = productsResult.rows;
            const priceById = new Map(products.map((p) => [String(p.id), Number(p.price) || 0]));
            const subtotal = items.reduce((sum, i) => sum + (priceById.get(String(i.productId)) || 0) * Number(i.quantity), 0);

            const isCod = paymentMethod === 'cod';
            const weightKg = packageWeightKg(items, products);
            const quote = await quoteCheckoutShipping({
                daneCode, weightKg, isCod,
                collectionCop: subtotal + FLAT_SHIPPING_COP,
                declaredValueCop: subtotal,
            });

            return res.json({
                success: true,
                data: {
                    cost: quote.cost,
                    source: quote.source,
                    etaDays: quote.etaDays,
                    freeFrom: FREE_SHIPPING_FROM_COP,
                    carrier: quote.source === 'envia' ? quote.carrier : null,
                    token: signQuote({ daneCode, weightKg, isCod, cost: quote.cost, carrier: carrierFromQuote(quote) }),
                },
            });
        } catch (err) {
            logger.error({ err }, '[POST /api/shipping/checkout-quote] Error:');
            return res.status(500).json({ success: false, error: 'No se pudo calcular el envío' });
        }
    }
);

// ─── POST /api/shipping/quote (admin) ──────────────────────────────────────

shippingRouter.post('/quote',
    authenticateToken, requireRole('admin'),
    [
        body('orderId').isInt(),
        body('weightKg').isFloat({ gt: 0 }).withMessage('Peso debe ser mayor a 0'),
        body('width').isInt({ min: 1 }),
        body('length').isInt({ min: 1 }),
        body('height').isInt({ min: 1 }),
        body('destinyDaneCode').matches(/^\d{5,8}$/).withMessage('Código DANE inválido'),
        body('declaredValueCop').isInt({ min: 1 }),
        body('paymentMode').isIn(['prepaid', 'cod']),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const { orderId, weightKg, width, length, height, destinyDaneCode, declaredValueCop } = req.body;

            const orderResult = await query(`SELECT id, currency FROM customer_orders WHERE id = ?`, [orderId]);
            if (!orderResult.rows.length) return res.status(404).json({ success: false, error: 'Orden no encontrada' });
            if (orderResult.rows[0].currency !== 'COP') {
                return res.status(422).json({ success: false, error: 'Mipaquete solo cubre envíos en Colombia (COP)' });
            }

            const useMipaquete = Boolean(process.env.MIPAQUETE_API_KEY && ORIGIN_DANE);
            const useInter = isInterConfigured() && Boolean(INTER_ORIGIN_DANE);
            const useEnvia = isEnviaConfigured() && Boolean(ENVIA_ORIGIN_DANE);
            if (!useMipaquete && !useInter && !useEnvia) {
                return res.status(503).json({ success: false, error: 'Ningún proveedor de envíos configurado (Envia.com, Mipaquete o Interrapidísimo)' });
            }

            // Se cotiza en paralelo: si un proveedor falla, las ofertas de los otros siguen sirviendo.
            const [mpResult, interResult, enviaResult] = await Promise.allSettled([
                useMipaquete
                    ? quoteShipping({
                        originDaneCode: ORIGIN_DANE,
                        destinyDaneCode,
                        quantity: 1,
                        width, length, height,
                        weight: weightKg,
                        declaredValue: declaredValueCop,
                    }).then((q) => (Array.isArray(q) ? q : []).map((o) => ({ provider: 'mipaquete', ...o })))
                    : [],
                useInter
                    ? quoteInter({ originDaneCode: INTER_ORIGIN_DANE, destinyDaneCode, weightKg, declaredValue: declaredValueCop })
                    : [],
                useEnvia
                    ? quoteEnvia({
                        originDaneCode: ENVIA_ORIGIN_DANE,
                        destinyDaneCode,
                        weightKg, width, length, height,
                        declaredValue: declaredValueCop,
                        codAmount: req.body.paymentMode === 'cod' ? declaredValueCop : 0,
                    })
                    : [],
            ]);
            const settled = [mpResult, interResult, enviaResult];
            if (settled.every((r) => r.status === 'rejected')) {
                throw mpResult.reason;
            }
            for (const r of settled) {
                if (r.status === 'rejected') logger.warn({ err: r.reason }, '[Shipping] Un proveedor falló al cotizar; se usan las ofertas de los otros');
            }

            const list = settled
                .flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
                .sort((a, b) => a.shippingCost - b.shippingCost);

            // Rastro de qué se cotizó (transportadoras y precios ofrecidos) para poder
            // auditar después contra la opción elegida en /create y detectar sobrecostos.
            logSystemAudit('shipping_quoted', 'customer_orders', orderId, {
                destinyDaneCode, weightKg, declaredValueCop,
                offers: list.map((q) => ({ provider: q.provider, deliveryCompany: q.deliveryCompany || q.deliveryCompanyId, cost: q.shippingCost })),
            }).catch(() => {});

            return res.json({ success: true, data: list });
        } catch (err) {
            return handleMipaqueteError(res, err, 'Error al cotizar el envío');
        }
    }
);

// ─── POST /api/shipping/create (admin) ─────────────────────────────────────

shippingRouter.post('/create',
    authenticateToken, requireRole('admin'),
    [
        body('orderId').isInt(),
        body('weightKg').isFloat({ gt: 0 }),
        body('width').isInt({ min: 1 }),
        body('length').isInt({ min: 1 }),
        body('height').isInt({ min: 1 }),
        body('destinyDaneCode').matches(/^\d{5,8}$/),
        body('declaredValueCop').isInt({ min: 1 }),
        body('paymentMode').isIn(['prepaid', 'cod']),
        body('deliveryCompanyId').notEmpty(),
        body('requestPickup').optional().isBoolean(),
        body('comments').optional().trim(),
        body('quotedShippingCostCop').optional().isInt({ min: 0 }),
        // Interrapidísimo exige documento del destinatario; customer_orders no lo guarda.
        body('receiverDocumentType').optional().isIn(['CC', 'CE', 'NI', 'TI', 'PA']).withMessage('Tipo de documento inválido'),
        body('receiverDocumentNumber').optional().trim().matches(/^[0-9A-Za-z-]{4,25}$/).withMessage('Número de documento inválido'),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const {
                orderId, weightKg, width, length, height, destinyDaneCode,
                declaredValueCop, paymentMode, deliveryCompanyId, requestPickup = true, comments,
                quotedShippingCostCop = null,
            } = req.body;
            const isInter = String(deliveryCompanyId).startsWith('inter:');
            const enviaTarget = parseEnviaCompanyId(deliveryCompanyId);
            const isEnvia = Boolean(enviaTarget);

            const data = await getOrderWithItems(orderId);
            if (!data) return res.status(404).json({ success: false, error: 'Orden no encontrada' });
            const { order } = data;

            if (order.currency !== 'COP') {
                return res.status(422).json({ success: false, error: 'Solo se generan guías nacionales para órdenes en COP' });
            }
            // Solo se puede despachar una orden que ya está pagada/en proceso. Evita
            // generar guía (y cobrar flete real) para pedidos aún no pagados o cancelados.
            if (!['paid', 'processing'].includes(order.status)) {
                return res.status(422).json({ success: false, error: `La orden está en estado '${order.status}' y no se puede despachar` });
            }
            if (isInter && (!req.body.receiverDocumentType || !req.body.receiverDocumentNumber)) {
                return res.status(422).json({ success: false, error: 'Interrapidísimo exige tipo y número de documento del destinatario' });
            }
            // El código de pasaporte de Inter está en su documento privado y sin
            // confirmar: mejor frenar aquí que crear una guía con un tipo inválido.
            if (isInter && req.body.receiverDocumentType === 'PA') {
                return res.status(422).json({ success: false, error: 'Interrapidísimo no tiene confirmado el pasaporte como tipo de documento. Despache este pedido con otra transportadora.' });
            }
            if (isEnvia && !ENVIA_ORIGIN_DANE) {
                return res.status(503).json({ success: false, error: 'ENVIA_ORIGIN_DANE no configurado' });
            }
            if (!isInter && !isEnvia && !ORIGIN_DANE) {
                return res.status(503).json({ success: false, error: 'MIPAQUETE_ORIGIN_DANE no configurado' });
            }

            // Valor a recaudar en destino (solo aplica a contraentrega; en prepago es 0).
            const collectionValueCop = paymentMode === 'cod' ? declaredValueCop : 0;

            // (1) INSERT antes de llamar a la API: el índice único parcial rechaza
            // el doble clic con un 409 amistoso, sin necesidad de locks manuales.
            let shipmentId;
            try {
                const insertResult = await query(
                    `INSERT INTO shipments
                        (order_id, provider, payment_mode, declared_value_cop, collection_value_cop, quoted_shipping_cost_cop,
                         package_weight_kg, package_width_cm, package_length_cm, package_height_cm,
                         destiny_dane_code, delivery_company_id, requested_pickup, created_by, status)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'created')
                     RETURNING id`,
                    [orderId, isInter ? 'interrapidisimo' : (isEnvia ? 'envia' : 'mipaquete'), paymentMode, declaredValueCop, collectionValueCop, quotedShippingCostCop,
                        weightKg, width, length, height,
                        destinyDaneCode, deliveryCompanyId, requestPickup ? 1 : 0, req.user.id]
                );
                shipmentId = insertResult.rows[0].id;
            } catch (err) {
                if (String(err.message).includes('UNIQUE')) {
                    return res.status(409).json({ success: false, error: 'Ya existe un envío activo para esta orden' });
                }
                throw err;
            }

            if (isInter) {
                return createInterShipment(req, res, { order, shipmentId, collectionValueCop });
            }
            if (isEnvia) {
                return createEnviaShipment(req, res, { order, shipmentId, collectionValueCop, ...enviaTarget });
            }

            // (2) Construir payload y llamar createSending
            const senderName = process.env.MIPAQUETE_SENDER_NAME || 'DobleYo';
            const senderSurname = process.env.MIPAQUETE_SENDER_SURNAME || 'Cafe';
            const [receiverName, ...receiverSurnameParts] = String(order.customer_name || '').trim().split(' ');
            const receiverSurname = receiverSurnameParts.join(' ') || receiverName;

            const payload = {
                adminTransactionData: { saleValue: paymentMode === 'cod' ? declaredValueCop : 0 },
                channel: 'DobleYo Café',
                comments: comments || order.shipping_notes || '',
                description: guideComments(order, comments),
                deliveryCompany: deliveryCompanyId,
                locate: {
                    originDaneCode: ORIGIN_DANE,
                    destinyDaneCode,
                    originCountryCode: '484',
                    destinyCountryCode: '484',
                },
                paymentType: paymentMode === 'cod' ? MP_PAYMENT_TYPE_COD : MP_PAYMENT_TYPE_PREPAID,
                productInformation: {
                    declaredValue: declaredValueCop,
                    forbiddenProduct: false,
                    height, large: length, width,
                    productReference: order.reference,
                    quantity: 1,
                    weight: weightKg,
                },
                receiver: {
                    name: receiverName || order.customer_name,
                    surname: receiverSurname,
                    cellPhone: (order.customer_phone || '').replace(/\D/g, '').slice(-10),
                    email: order.customer_email,
                    destinationAddress: addressWithDetails(order),
                    prefix: '+57',
                    nit: '-',
                    nitType: '-',
                },
                sender: {
                    name: senderName,
                    surname: senderSurname,
                    cellPhone: process.env.MIPAQUETE_SENDER_CELLPHONE || '',
                    email: process.env.MIPAQUETE_SENDER_EMAIL || '',
                    pickupAddress: process.env.MIPAQUETE_SENDER_PICKUP_ADDRESS || '',
                    prefix: '+57',
                    nit: process.env.MIPAQUETE_SENDER_NIT || '-',
                    nitType: process.env.MIPAQUETE_SENDER_NIT_TYPE || 'NIT',
                },
                requestPickup: requestPickup ? 'true' : 'false',
                user: process.env.MIPAQUETE_USER_ID,
            };

            let mpCode;
            try {
                const created = await createSending(payload);
                mpCode = created?.mpCode;
                if (!mpCode) throw new MipaqueteError('Mipaquete no devolvió mpCode', { retriable: false, body: created });
            } catch (err) {
                // (3) liberar el candado: status='error' permite reintentar
                await query(`UPDATE shipments SET status = 'error', error_detail = ? WHERE id = ?`,
                    [String(err.message).slice(0, 500), shipmentId]);
                return handleMipaqueteError(res, err, 'Error al crear el envío');
            }

            await query(`UPDATE shipments SET mp_code = ? WHERE id = ?`, [String(mpCode), shipmentId]);

            // (4) Intentar obtener guía/PDF de inmediato; puede no estar lista aún (tolerar)
            let guideNumber = null;
            let pdfUrls = null;
            try {
                const sendings = await getSendings({ mpCode });
                const match = matchSendingByMpCode(sendings?.sendings || [], mpCode);
                if (match) {
                    guideNumber = match['Número de Guía'] || null;
                    pdfUrls = match.pdfGuide || null;
                } else {
                    logger.warn({ mpCode, shipmentId }, '[Shipping] getSendings no devolvió un match para el mpCode recién creado');
                }
            } catch (err) {
                logger.warn({ err, mpCode }, '[Shipping] No se pudo obtener guía inmediata, se completará por refresh');
            }

            await query(
                `UPDATE shipments SET guide_number = ?, pdf_guide_urls = ?, tracking_updated_at = datetime('now') WHERE id = ?`,
                [guideNumber, pdfUrls ? JSON.stringify(pdfUrls) : null, shipmentId]
            );

            await logAudit(req.user.id, 'create', 'shipments', shipmentId, {
                orderId, mpCode, deliveryCompanyId, paymentMode,
                collectionValueCop, quotedShippingCostCop, weightKg, destinyDaneCode,
            });

            if (guideNumber) {
                await query(`UPDATE customer_orders SET status = 'shipped' WHERE id = ? AND status NOT IN ('delivered','cancelled','refunded')`, [orderId]);
                await query(`UPDATE shipments SET guide_notified_at = datetime('now') WHERE id = ?`, [shipmentId]);
                runInBackground(sendShippingNotificationEmail(order.customer_email, order.customer_name, {
                    reference: order.reference,
                    guideNumber,
                    deliveryCompanyName: req.body.deliveryCompanyName || '',
                    trackingUrl: trackingPageFor(order),
                    lang: orderLang(order),
                    isCod: paymentMode === 'cod',
                    collectionValue: paymentMode === 'cod' ? declaredValueCop : 0,
                }), 'el correo de despacho');
            }

            return res.status(201).json({ success: true, data: { shipmentId, mpCode, guideNumber, pdfUrls } });
        } catch (err) {
            logger.error({ err }, '[POST /api/shipping/create] Error:');
            return res.status(500).json({ success: false, error: 'Error al crear el envío' });
        }
    }
);

// Rama Interrapidísimo de POST /create. A diferencia de Mipaquete, la admisión
// devuelve el número de guía en la misma respuesta, así que no hay envíos
// huérfanos que reconciliar: si la llamada falla, el envío queda en 'error'.
async function createInterShipment(req, res, { order, shipmentId, collectionValueCop }) {
    const {
        orderId, weightKg, width, length, height, destinyDaneCode, declaredValueCop, paymentMode,
        deliveryCompanyId, requestPickup = true, comments, quotedShippingCostCop = null,
        receiverDocumentType, receiverDocumentNumber,
    } = req.body;
    const serviceId = Number(String(deliveryCompanyId).split(':')[1]);
    const [name, firstSurname, ...rest] = String(order.customer_name || '').trim().split(/\s+/);

    let admission;
    try {
        admission = await createInterAdmission({
            serviceId,
            weightKg, width, length, height,
            declaredValue: declaredValueCop,
            contents: 'Café',
            applyCod: paymentMode === 'cod',
            notes: guideComments(order, comments),
            receiver: {
                documentType: receiverDocumentType,
                documentNumber: receiverDocumentNumber,
                name: name || order.customer_name,
                firstSurname: firstSurname || name,
                secondSurname: rest.join(' '),
                phone: (order.customer_phone || '').replace(/\D/g, '').slice(-10),
                address: addressWithDetails(order),
                daneCode: destinyDaneCode,
                email: order.customer_email,
            },
        });
        if (!admission?.numeroPreenvio) {
            throw new InterError('Interrapidísimo no devolvió número de guía', { body: admission });
        }
    } catch (err) {
        await query(`UPDATE shipments SET status = 'error', error_detail = ? WHERE id = ?`,
            [String(err.message).slice(0, 500), shipmentId]);
        return handleMipaqueteError(res, err, 'Error al crear la guía en Interrapidísimo');
    }

    const guideNumber = String(admission.numeroPreenvio);
    const actualCost = Math.round(Number(admission.valorFlete || 0) + Number(admission.valorSobreFlete || 0)) || null;
    const deliveryCompanyName = req.body.deliveryCompanyName || 'Interrapidísimo';

    // La recogida es opcional y no debe tumbar la guía ya creada.
    let pickupCode = null;
    let status = 'created';
    if (requestPickup) {
        try {
            const pickup = await requestInterPickup([guideNumber]);
            pickupCode = pickup?.IdRecogida ? String(pickup.IdRecogida) : null;
            if (pickupCode) status = 'pickup_requested';
        } catch (err) {
            logger.warn({ err, guideNumber }, '[Shipping] Inter: guía creada pero la recogida falló; programarla desde el portal de Inter');
        }
    }

    await query(
        `UPDATE shipments SET guide_number = ?, pickup_code = ?, delivery_company_name = ?, actual_shipping_cost_cop = ?,
            pdf_guide_urls = ?, status = ?, guide_notified_at = datetime('now'), tracking_updated_at = datetime('now')
         WHERE id = ?`,
        [guideNumber, pickupCode, deliveryCompanyName, actualCost,
            JSON.stringify([`/api/shipping/${shipmentId}/guide.pdf`]), status, shipmentId]
    );
    await query(`UPDATE customer_orders SET status = 'shipped' WHERE id = ? AND status NOT IN ('delivered','cancelled','refunded')`, [orderId]);

    await logAudit(req.user.id, 'create', 'shipments', shipmentId, {
        orderId, provider: 'interrapidisimo', guideNumber, serviceId, paymentMode,
        collectionValueCop, quotedShippingCostCop, actualCost, weightKg, destinyDaneCode, pickupCode,
    });

    runInBackground(sendShippingNotificationEmail(order.customer_email, order.customer_name, {
        reference: order.reference,
        guideNumber,
        deliveryCompanyName: 'Interrapidísimo',
        trackingUrl: trackingPageFor(order),
        lang: orderLang(order),
        isCod: paymentMode === 'cod',
        collectionValue: collectionValueCop,
    }), 'el correo de despacho (Inter)');

    return res.status(201).json({
        success: true,
        data: { shipmentId, guideNumber, pickupCode, pickupRequested: Boolean(pickupCode), pdfUrls: [`/api/shipping/${shipmentId}/guide.pdf`] },
    });
}

// Rama Envia.com de POST /create. La guía, el PDF y la URL de rastreo llegan en
// la misma respuesta; si la llamada falla, el envío queda en 'error' y se puede
// reintentar.
async function createEnviaShipment(req, res, { order, shipmentId, collectionValueCop, carrier, service }) {
    const {
        orderId, weightKg, width, length, height, destinyDaneCode, declaredValueCop, paymentMode,
        requestPickup = true, comments, quotedShippingCostCop = null,
    } = req.body;

    let label;
    try {
        label = await createEnviaLabel({
            carrier, service,
            originDaneCode: ENVIA_ORIGIN_DANE,
            receiver: {
                name: order.customer_name,
                email: order.customer_email,
                phone: order.customer_phone,
                street: order.shipping_address,
                district: order.shipping_neighborhood,
                reference: order.shipping_reference,
                daneCode: destinyDaneCode,
                identificationNumber: req.body.receiverDocumentNumber || order.customer_document_number,
            },
            weightKg, width, length, height,
            declaredValue: declaredValueCop,
            contents: 'Café',
            codAmount: collectionValueCop,
            comments: guideComments(order, comments),
        });
    } catch (err) {
        await query(`UPDATE shipments SET status = 'error', error_detail = ? WHERE id = ?`,
            [String(err.message).slice(0, 500), shipmentId]);
        return handleMipaqueteError(res, err, 'Error al crear la guía en Envia.com');
    }

    const deliveryCompanyName = req.body.deliveryCompanyName || carrier;

    // La recogida es opcional y no debe tumbar la guía ya creada.
    let pickupCode = null;
    let status = 'created';
    if (requestPickup) {
        try {
            const pickup = await requestEnviaPickup({
                carrier: label.carrier,
                trackingNumbers: [label.trackingNumber],
                originDaneCode: ENVIA_ORIGIN_DANE,
                totalWeightKg: weightKg,
                totalPackages: 1,
            });
            pickupCode = pickup.confirmation;
            if (pickupCode) status = 'pickup_requested';
        } catch (err) {
            logger.warn({ err, guideNumber: label.trackingNumber }, '[Shipping] Envia: guía creada pero la recogida falló; programarla desde el panel de Envia');
        }
    }

    await query(
        `UPDATE shipments SET guide_number = ?, pickup_code = ?, delivery_company_name = ?, actual_shipping_cost_cop = ?,
            pdf_guide_urls = ?, tracking_url = ?, status = ?, guide_notified_at = datetime('now'), tracking_updated_at = datetime('now')
         WHERE id = ?`,
        [label.trackingNumber, pickupCode, deliveryCompanyName, label.totalPrice,
            label.labelUrl ? JSON.stringify([label.labelUrl]) : null, label.trackUrl, status, shipmentId]
    );
    await query(`UPDATE customer_orders SET status = 'shipped' WHERE id = ? AND status NOT IN ('delivered','cancelled','refunded')`, [orderId]);

    await logAudit(req.user.id, 'create', 'shipments', shipmentId, {
        orderId, provider: 'envia', guideNumber: label.trackingNumber, carrier: label.carrier, service: label.service,
        paymentMode, collectionValueCop, quotedShippingCostCop, actualCost: label.totalPrice, weightKg, destinyDaneCode, pickupCode,
    });

    runInBackground(sendShippingNotificationEmail(order.customer_email, order.customer_name, {
        reference: order.reference,
        guideNumber: label.trackingNumber,
        deliveryCompanyName,
        trackingUrl: trackingPageFor(order),
        lang: orderLang(order),
        isCod: paymentMode === 'cod',
        collectionValue: collectionValueCop,
    }), 'el correo de despacho (Envia)');

    return res.status(201).json({
        success: true,
        data: {
            shipmentId, guideNumber: label.trackingNumber, pickupCode, pickupRequested: Boolean(pickupCode),
            pdfUrls: label.labelUrl ? [label.labelUrl] : [], trackingUrl: label.trackUrl,
        },
    });
}

// ─── GET /api/shipping/:id/detail (admin) ──────────────────────────────────
// Ficha del envío: datos de la orden, costos (cotizado vs. real), motivo del
// error si lo hubo e historial de estados.

shippingRouter.get('/:id/detail', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const result = await query(
            `SELECT s.*, o.reference, o.status AS order_status, o.created_at AS order_created_at,
                    o.customer_name, o.customer_email, o.customer_phone,
                    o.shipping_address, o.shipping_city, o.shipping_department, o.shipping_cop,
                    o.shipping_neighborhood, o.shipping_reference, o.shipping_notes
             FROM shipments s JOIN customer_orders o ON o.id = s.order_id
             WHERE s.id = ?`,
            [req.params.id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Envío no encontrado' });
        const shipment = result.rows[0];

        const events = await query(
            `SELECT source, update_state, description, event_date, created_at
             FROM shipment_events
             WHERE shipment_id = ? AND update_state IS NOT NULL
             ORDER BY COALESCE(event_date, created_at) DESC`,
            [shipment.id]
        );
        // Las fechas de las transportadoras llegan en formatos distintos: se
        // ordenan ya interpretadas, no como texto.
        const sorted = sortEventsDesc(events.rows);

        const trackingUrl = shipment.tracking_url
            || (shipment.provider === 'interrapidisimo' && shipment.guide_number ? trackingUrlForGuide(shipment.guide_number) : null);

        // Cadena de custodia: quién lo tiene ahora y desde cuándo lo movió la transportadora.
        const custody = custodyOf({ shipmentStatus: shipment.status, orderStatus: shipment.order_status, receiptStatus: shipment.receipt_status });
        const stage = journeyStage({
            shipmentStatus: shipment.status,
            orderStatus: shipment.order_status,
            receiptStatus: shipment.receipt_status,
            lastEvent: sorted[0] || null,
        });
        const firstEvent = sorted[sorted.length - 1] || null;
        // En ISO: event_date llega en el formato de cada transportadora (hora de
        // Colombia) y created_at es UTC de SQLite.
        const carrierSince = firstEvent
            ? (toIsoDate(firstEvent.event_date) || toIsoDate(firstEvent.created_at, { assumeUtc: true }))
            : null;

        return res.json({ success: true, data: { shipment, events: sorted, trackingUrl, custody, stage, carrierSince } });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping/:id/detail] Error:');
        return res.status(500).json({ success: false, error: 'Error al consultar el envío' });
    }
});

// Guías de Inter elegibles para una operación en lote (recogida o planilla).
async function loadInterGuides(shipmentIds, statuses) {
    const idPlaceholders = shipmentIds.map(() => '?').join(', ');
    const statusPlaceholders = statuses.map(() => '?').join(', ');
    const result = await query(
        `SELECT id, guide_number, status FROM shipments
         WHERE id IN (${idPlaceholders}) AND provider = 'interrapidisimo'
           AND guide_number IS NOT NULL AND status IN (${statusPlaceholders})`,
        [...shipmentIds, ...statuses]
    );
    return result.rows;
}

const batchValidators = [
    body('shipmentIds').isArray({ min: 1, max: 150 }).withMessage('Seleccione entre 1 y 150 envíos'),
    body('shipmentIds.*').isInt({ min: 1 }).toInt(),
];

// ─── POST /api/shipping/inter/pickup (admin) ───────────────────────────────
// Una sola recogida para varias guías del día, o reintento de una recogida
// que falló al crear la guía.

shippingRouter.post('/inter/pickup',
    authenticateToken, requireRole('admin'),
    [...batchValidators, body('pickupDate').optional().isISO8601().withMessage('Fecha de recogida inválida')],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const rows = await loadInterGuides(req.body.shipmentIds, ['created']);
            if (!rows.length) {
                return res.status(422).json({ success: false, error: 'Ninguno de los envíos seleccionados es una guía de Interrapidísimo pendiente de recogida' });
            }

            const pickupDate = req.body.pickupDate ? new Date(req.body.pickupDate) : new Date();
            const pickup = await requestInterPickup(rows.map((r) => r.guide_number), pickupDate);
            const pickupCode = pickup?.IdRecogida ? String(pickup.IdRecogida) : null;
            if (!pickupCode) {
                throw new InterError(pickup?.mensajePreenviosAsociados || 'Interrapidísimo no confirmó la recogida', { body: pickup });
            }

            const excluded = new Set((pickup.preenviosNoIncluidos || []).map(String));
            const included = rows.filter((r) => !excluded.has(String(r.guide_number)));
            for (const r of included) {
                await query(
                    `UPDATE shipments SET pickup_code = ?, requested_pickup = 1, status = 'pickup_requested'
                     WHERE id = ? AND status = 'created'`,
                    [pickupCode, r.id]
                );
            }

            await logAudit(req.user.id, 'pickup', 'shipments', pickupCode, {
                provider: 'interrapidisimo', shipmentIds: included.map((r) => r.id), excluded: [...excluded],
                pickupDate: pickupDate.toISOString(),
            });

            return res.json({
                success: true,
                data: {
                    pickupCode,
                    included: included.map((r) => r.guide_number),
                    excluded: [...excluded],
                    skipped: req.body.shipmentIds.length - rows.length,
                },
            });
        } catch (err) {
            return handleMipaqueteError(res, err, 'Error al solicitar la recogida');
        }
    }
);

// ─── POST /api/shipping/inter/manifest (admin) ─────────────────────────────
// Planilla de recolección en PDF para que la firme el mensajero.

shippingRouter.post('/inter/manifest',
    authenticateToken, requireRole('admin'),
    batchValidators,
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const rows = await loadInterGuides(req.body.shipmentIds, ['created', 'pickup_requested']);
            if (!rows.length) {
                return res.status(422).json({ success: false, error: 'Ninguno de los envíos seleccionados es una guía de Interrapidísimo por despachar' });
            }

            const manifest = await generateInterManifest(rows.map((r) => r.guide_number));
            await logAudit(req.user.id, 'manifest', 'shipments', manifest.manifestNumber || 'sin-numero', {
                provider: 'interrapidisimo', shipmentIds: rows.map((r) => r.id), rejected: manifest.rejected,
            });

            res.setHeader('Content-Type', 'application/pdf');
            res.setHeader('Content-Disposition', `attachment; filename="planilla-${manifest.manifestNumber || 'inter'}.pdf"`);
            res.setHeader('X-Rejected-Guides', manifest.rejected.join(','));
            return res.send(manifest.pdf);
        } catch (err) {
            return handleMipaqueteError(res, err, 'Error al generar la planilla');
        }
    }
);

// ─── GET /api/shipping/:id/guide.pdf (admin) ───────────────────────────────
// Inter entrega la guía en base64 (no como URL), así que se sirve desde aquí.

shippingRouter.get('/:id/guide.pdf', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const result = await query(`SELECT provider, guide_number FROM shipments WHERE id = ?`, [req.params.id]);
        const shipment = result.rows[0];
        if (!shipment || shipment.provider !== 'interrapidisimo' || !shipment.guide_number) {
            return res.status(404).json({ success: false, error: 'Guía no disponible' });
        }
        const pdf = await getInterGuidePdf(shipment.guide_number, { small: req.query.format === 'small' });
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `inline; filename="guia-${shipment.guide_number}.pdf"`);
        return res.send(pdf);
    } catch (err) {
        return handleMipaqueteError(res, err, 'Error al obtener la guía');
    }
});

// ─── POST /api/shipping/:id/refresh (admin) ────────────────────────────────

shippingRouter.post('/:id/refresh', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const result = await refreshShipment(Number(req.params.id), 'manual');
        if (!result) return res.status(404).json({ success: false, error: 'Envío no encontrado' });
        return res.json({ success: true, data: result });
    } catch (err) {
        return handleMipaqueteError(res, err, 'Error al refrescar el envío');
    }
});

// Toma el envío cuyo mpCode explícito coincida; si la respuesta no trae el campo
// (algunas variantes de la API lo omiten) pero solo hay un resultado, se acepta
// -- pero nunca se toma a ciegas el primero de una lista con varios resultados.
export function matchSendingByMpCode(sendings, mpCode) {
    if (!Array.isArray(sendings) || !sendings.length) return null;
    const target = String(mpCode);
    const explicit = sendings.find((s) => {
        const val = s.mpCode ?? s.mp_code ?? s.MpCode;
        return val != null && String(val) === target;
    });
    if (explicit) return explicit;
    return sendings.length === 1 ? sendings[0] : null;
}

// Mapea el estado crudo de Mipaquete a nuestro enum interno usando SOLO el
// evento más reciente (no todo el historial: un "entregado" viejo no debe
// contaminar un estado posterior). Las negaciones/fallos de entrega se evalúan
// ANTES que "entregado" con límites de palabra, para no confundir "No entregado"
// o "Entrega fallida" con una entrega exitosa.
export function mapTrackingStateToStatus(events) {
    if (!Array.isArray(events) || !events.length) return null;

    const sorted = [...events].sort((a, b) => new Date(a.date || 0) - new Date(b.date || 0));
    const latest = sorted[sorted.length - 1];
    const text = `${latest.updateState || ''} ${latest.description || ''}`.toLowerCase();

    if (/\bno\s+entregado\b|entrega\s+fallida|intento\s+de\s+entrega|novedad/.test(text)) return 'in_transit';
    if (/devuel|devoluci|retorno/.test(text)) return 'returned';
    if (/cancelado/.test(text)) return 'cancelled';
    if (/\bentregado\b/.test(text)) return 'delivered';
    if (/recolec|transito|tránsito|camino/.test(text)) return 'in_transit';
    if (/recogida|pendiente por recog/.test(text)) return 'pickup_requested';
    return null; // sin cambio de estado reconocible
}

// Novedades que exigen gestión manual: entrega fallida, devolución o cancelación.
// Deliberadamente NO incluye tránsito ni entrega exitosa (esos no son problema).
export function isShippingIssueEvent(ev) {
    const text = `${ev?.updateState || ''} ${ev?.description || ''}`.toLowerCase();
    if (!text.trim()) return false;
    return /\bno\s+entregado\b|entrega\s+fallida|intento\s+de\s+entrega|novedad|devuel|devoluci|retorno|cancelado/.test(text);
}

// Novedades en las que el cliente puede ayudar (intento fallido, error en la
// dirección, no entregable). Pérdida, daño, rechazo, devolución y cancelación
// las gestiona el equipo: no se le escribe al cliente por esas.
export function isCustomerActionableIssue(ev) {
    if (!isShippingIssueEvent(ev)) return false;
    const text = `${ev?.updateState || ''} ${ev?.description || ''}`.toLowerCase();
    if (/perdid|dañad|rechaz|devuel|devoluci|retorno|cancelad/.test(text)) return false;
    return /\bno\s+entregado\b|entrega\s+fallida|intentos?\s+de\s+entrega|direcci[oó]n|no\s+entregable|novedad/.test(text);
}

/**
 * Evento nuevo de novedad: alerta al equipo (ntfy) y, si el cliente puede
 * resolverla, le escribe para que confirme la dirección. No escribe si el mismo
 * refresco ya trae el pedido como entregado.
 */
function handleShippingIssue(shipment, ev, { guideNumber, deliveryCompanyName, newStatus }) {
    notifyShippingIssue({
        reference:    shipment.reference,
        customerName: shipment.customer_name,
        guideNumber,
        state:        ev.updateState,
        description:  ev.description,
    });
    if (newStatus === 'delivered' || !shipment.customer_email || !isCustomerActionableIssue(ev)) return;
    const address = [
        addressWithDetails(shipment),
        [shipment.shipping_city, shipment.shipping_department].filter(Boolean).join(', '),
    ].filter(Boolean).join(' · ');
    // runInBackground: el refresco del webhook ya corre después de responder y
    // una promesa suelta puede quedar a medias al pausarse la instancia (AGENTS.md 3.13).
    runInBackground(sendShippingIssueEmail(shipment.customer_email, shipment.customer_name, {
        reference: shipment.reference,
        guideNumber,
        deliveryCompanyName,
        issue: String(ev.updateState || '').replace(/^Novedad:\s*/i, '') || ev.description,
        address,
        lang: orderLang(shipment),
    }), `el correo de novedad del pedido ${shipment.reference}`);
}

// Exportada para la consulta pública de /api/tracking (refresco si el dato está viejo).
export async function refreshShipment(shipmentId, source) {
    const shipmentResult = await query(
        `SELECT s.*, o.reference, o.currency, o.lang, o.customer_name, o.customer_email,
                o.shipping_address, o.shipping_city, o.shipping_department,
                o.shipping_neighborhood, o.shipping_reference
         FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE s.id = ?`,
        [shipmentId]
    );
    if (!shipmentResult.rows.length) return null;
    const shipment = shipmentResult.rows[0];
    if (shipment.provider === 'interrapidisimo') return refreshInterShipment(shipment, source);
    if (shipment.provider === 'envia') return refreshEnviaShipment(shipment, source);
    if (!shipment.mp_code) return { shipment, updated: false };

    const [sendings, tracking] = await Promise.all([
        getSendings({ mpCode: shipment.mp_code }).catch(() => null),
        getTracking(shipment.mp_code).catch(() => null),
    ]);

    const match = matchSendingByMpCode(sendings?.sendings || [], shipment.mp_code);
    if (sendings?.sendings?.length && !match) {
        logger.warn({ mpCode: shipment.mp_code, shipmentId }, '[Shipping] getSendings devolvió resultados pero ninguno coincide con el mpCode');
    }
    const guideNumber = match?.['Número de Guía'] || shipment.guide_number;
    const pickupCode = match?.['Número de Recolección'] || shipment.pickup_code;
    const pdfUrls = match?.pdfGuide || (shipment.pdf_guide_urls ? JSON.parse(shipment.pdf_guide_urls) : null);
    const deliveryCompanyName = tracking?.deliveryCompanyName || shipment.delivery_company_name;
    const trackingEvents = tracking?.tracking || [];

    const mappedStatus = mapTrackingStateToStatus(trackingEvents);
    const newStatus = mappedStatus || shipment.status;

    await query(
        `UPDATE shipments SET
            guide_number = ?, pickup_code = ?, pdf_guide_urls = ?, delivery_company_name = ?,
            tracking_snapshot = ?, tracking_updated_at = datetime('now'),
            status = CASE WHEN status IN ('cancelled') THEN status ELSE ? END
         WHERE id = ?`,
        [guideNumber, pickupCode, pdfUrls ? JSON.stringify(pdfUrls) : null, deliveryCompanyName,
            JSON.stringify(trackingEvents), newStatus, shipmentId]
    );

    for (const ev of trackingEvents) {
        // Evitar duplicar eventos ya guardados (comparación simple por estado+fecha)
        const exists = await query(
            `SELECT 1 FROM shipment_events WHERE shipment_id = ? AND update_state = ? AND event_date = ? LIMIT 1`,
            [shipmentId, ev.updateState || null, ev.date || null]
        );
        if (!exists.rows.length) {
            await query(
                `INSERT INTO shipment_events (shipment_id, source, update_state, description, event_date)
                 VALUES (?, ?, ?, ?, ?)`,
                [shipmentId, source, ev.updateState || null, ev.description || null, ev.date || null]
            );

            // Solo se alerta por eventos NUEVOS: cada refresh re-consulta todo el
            // historial de tracking, así que notificar fuera de este guard mandaría
            // la misma novedad una y otra vez.
            if (isShippingIssueEvent(ev)) {
                handleShippingIssue(shipment, ev, { guideNumber, deliveryCompanyName, newStatus });
            }
        }
    }

    // Primera vez que aparece la guía → notificar y marcar orden 'shipped'
    if (guideNumber && !shipment.guide_notified_at) {
        await query(`UPDATE shipments SET guide_notified_at = datetime('now') WHERE id = ?`, [shipmentId]);
        await query(`UPDATE customer_orders SET status = 'shipped' WHERE id = ? AND status NOT IN ('delivered','cancelled','refunded')`, [shipment.order_id]);
        runInBackground(sendShippingNotificationEmail(shipment.customer_email, shipment.customer_name, {
            reference: shipment.reference,
            guideNumber,
            deliveryCompanyName: deliveryCompanyName || '',
            trackingUrl: trackingPageFor(shipment),
            lang: orderLang(shipment),
            isCod: shipment.payment_mode === 'cod',
            collectionValue: shipment.collection_value_cop,
        }), 'el correo de despacho');
    }

    if (newStatus === 'delivered' && shipment.status !== 'delivered') {
        const delivered = await query(
            `UPDATE customer_orders SET status = 'delivered' WHERE id = ? AND status NOT IN ('cancelled','refunded') RETURNING id`,
            [shipment.order_id]
        );
        if (!delivered.rows.length) {
            logger.warn({ orderId: shipment.order_id, shipmentId }, '[Shipping] Tracking marca entregado pero la orden está cancelada/reembolsada; se ignora el cambio de estado de la orden');
        } else {
            notifyDelivered(shipment.id);
        }
    }

    return { shipmentId, guideNumber, pickupCode, status: newStatus, pdfUrls };
}

async function refreshInterShipment(shipment, source) {
    if (!shipment.guide_number) return { shipment, updated: false };

    const statuses = await getInterStatuses([shipment.guide_number]);
    const estados = statuses.get(String(shipment.guide_number)) || [];
    const events = interStatesToEvents(estados);
    const newStatus = mapInterStatus(estados) || shipment.status;

    await query(
        `UPDATE shipments SET tracking_snapshot = ?, tracking_updated_at = datetime('now'),
            status = CASE WHEN status IN ('cancelled') THEN status ELSE ? END
         WHERE id = ?`,
        [JSON.stringify(events), newStatus, shipment.id]
    );

    for (const ev of events) {
        const exists = await query(
            `SELECT 1 FROM shipment_events WHERE shipment_id = ? AND update_state = ? AND event_date = ? LIMIT 1`,
            [shipment.id, ev.updateState || null, ev.date || null]
        );
        if (exists.rows.length) continue;
        await query(
            `INSERT INTO shipment_events (shipment_id, source, update_state, description, event_date)
             VALUES (?, ?, ?, ?, ?)`,
            [shipment.id, source, ev.updateState || null, ev.description || null, ev.date || null]
        );
        if (isShippingIssueEvent(ev)) {
            handleShippingIssue(shipment, ev, {
                guideNumber: shipment.guide_number,
                deliveryCompanyName: shipment.delivery_company_name,
                newStatus,
            });
        }
    }

    if (newStatus === 'delivered' && shipment.status !== 'delivered') {
        const delivered = await query(
            `UPDATE customer_orders SET status = 'delivered' WHERE id = ? AND status NOT IN ('cancelled','refunded') RETURNING id`,
            [shipment.order_id]
        );
        if (delivered.rows.length) notifyDelivered(shipment.id);
    }

    return { shipmentId: shipment.id, guideNumber: shipment.guide_number, pickupCode: shipment.pickup_code, status: newStatus };
}

async function refreshEnviaShipment(shipment, source) {
    if (!shipment.guide_number) return { shipment, updated: false };

    const guides = await trackEnvia([shipment.guide_number]);
    const guide = guides.get(String(shipment.guide_number)) || null;
    const events = enviaGuideToEvents(guide);
    const newStatus = mapEnviaStatus(guide) || shipment.status;

    await query(
        `UPDATE shipments SET tracking_snapshot = ?, tracking_updated_at = datetime('now'),
            status = CASE WHEN status IN ('cancelled') THEN status ELSE ? END
         WHERE id = ?`,
        [JSON.stringify(events), newStatus, shipment.id]
    );

    for (const ev of events) {
        // IS en vez de =: la novedad sintética de Envia no trae fecha (NULL).
        const exists = await query(
            `SELECT 1 FROM shipment_events WHERE shipment_id = ? AND update_state = ? AND event_date IS ? LIMIT 1`,
            [shipment.id, ev.updateState || null, ev.date || null]
        );
        if (exists.rows.length) continue;
        await query(
            `INSERT INTO shipment_events (shipment_id, source, update_state, description, event_date)
             VALUES (?, ?, ?, ?, ?)`,
            [shipment.id, source, ev.updateState || null, ev.description || null, ev.date || null]
        );
        if (isShippingIssueEvent(ev)) {
            handleShippingIssue(shipment, ev, {
                guideNumber: shipment.guide_number,
                deliveryCompanyName: shipment.delivery_company_name,
                newStatus,
            });
        }
    }

    if (newStatus === 'delivered' && shipment.status !== 'delivered') {
        const delivered = await query(
            `UPDATE customer_orders SET status = 'delivered' WHERE id = ? AND status NOT IN ('cancelled','refunded') RETURNING id`,
            [shipment.order_id]
        );
        if (delivered.rows.length) notifyDelivered(shipment.id);
    }

    return { shipmentId: shipment.id, guideNumber: shipment.guide_number, pickupCode: shipment.pickup_code, status: newStatus };
}

// Envíos "created" con mp_code NULL: createSending pudo tener éxito en Mipaquete
// pero el proceso murió antes de persistir el mpCode localmente. Se reconcilian
// buscando por la referencia de la orden; si no aparecen tras varios intentos,
// se liberan marcándolos 'error' (el índice único parcial los ignora en ese estado).
async function recoverOrphanShipments(limit = 5) {
    const orphans = await query(
        `SELECT s.id, s.recovery_attempts, o.reference
         FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE s.status = 'created' AND s.mp_code IS NULL AND s.provider = 'mipaquete'
           AND datetime(s.created_at) < datetime('now', '-10 minutes')
         ORDER BY s.created_at ASC
         LIMIT ?`,
        [limit]
    );

    const results = [];
    for (const row of orphans.rows) {
        try {
            const found = await findSendingByReference(row.reference);
            if (found?.mpCode) {
                await query(`UPDATE shipments SET mp_code = ? WHERE id = ?`, [String(found.mpCode), row.id]);
                await logSystemAudit('recover', 'shipments', row.id, { reference: row.reference, mpCode: found.mpCode });
                results.push({ shipmentId: row.id, ok: true, action: 'adopted' });
            } else {
                const attempts = (row.recovery_attempts || 0) + 1;
                if (attempts >= 3) {
                    await query(
                        `UPDATE shipments SET status = 'error', recovery_attempts = ?,
                            error_detail = 'No se pudo reconciliar con Mipaquete tras crear el envío (posible fallo a mitad de proceso)'
                         WHERE id = ?`,
                        [attempts, row.id]
                    );
                    await logSystemAudit('recover_failed', 'shipments', row.id, { reference: row.reference, attempts });
                    results.push({ shipmentId: row.id, ok: false, action: 'marked_error' });
                } else {
                    await query(`UPDATE shipments SET recovery_attempts = ? WHERE id = ?`, [attempts, row.id]);
                    results.push({ shipmentId: row.id, ok: false, action: 'retry_later' });
                }
            }
        } catch (err) {
            logger.error({ err, shipmentId: row.id }, '[Shipping] Error reconciliando envío huérfano');
            results.push({ shipmentId: row.id, ok: false, error: err.message });
        }
    }
    return results;
}

// Órdenes que nunca completaron el pago: se cancelan tras 48h para no acumular
// pedidos fantasma que bloqueen reportes ni queden "abiertos" indefinidamente.
async function expireAbandonedOrders(hours = 48) {
    const result = await query(
        `UPDATE customer_orders SET status = 'cancelled'
         WHERE status = 'pending_payment' AND datetime(created_at) < datetime('now', ?)
         RETURNING id, reference`,
        [`-${hours} hours`]
    );
    for (const row of result.rows) {
        logSystemAudit('expire', 'customer_orders', row.id, { reference: row.reference, reason: `pending_payment > ${hours}h` }).catch(() => {});
    }
    return result.rows.length;
}

// Reintenta el email de confirmación de los pedidos confirmados que no lo
// recibieron (Resend falló en el webhook o al crear un contraentrega). Ventana de
// 48h: pasado eso, se asume que el cliente ya fue atendido por otro canal
// (soporte) y se deja de insistir.
async function retryPendingConfirmationEmails(limit = 10) {
    const pending = await query(
        `SELECT id FROM customer_orders
         WHERE status IN ('paid', 'processing') AND confirmation_email_sent_at IS NULL
           AND datetime(created_at) > datetime('now', '-48 hours')
         ORDER BY created_at ASC
         LIMIT ?`,
        [limit]
    );

    let sent = 0;
    for (const order of pending.rows) {
        if (await sendConfirmationEmailForOrder(order.id)) sent++;
    }
    return sent;
}

// Lógica compartida entre el botón admin (POST /refresh-all) y el disparador
// externo programado (POST /cron-refresh-all). Presupuesto de tiempo acotado
// para respetar límites de funciones serverless. Además de refrescar tracking,
// recupera envíos huérfanos, concilia con Wompi los pagos sin confirmar, expira
// órdenes abandonadas y reintenta emails de confirmación pendientes — todo bajo
// el mismo presupuesto.
async function runShippingMaintenance() {
    const startedAt = Date.now();
    const TIME_BUDGET_MS = 8000;
    const MAX_ITEMS = 20;
    const timeLeft = () => TIME_BUDGET_MS - (Date.now() - startedAt);

    const pending = await query(
        `SELECT id FROM shipments
         WHERE status IN ('created','pickup_requested','in_transit')
           AND (mp_code IS NOT NULL OR (provider IN ('interrapidisimo','envia') AND guide_number IS NOT NULL))
         ORDER BY COALESCE(tracking_updated_at, created_at) ASC
         LIMIT ?`,
        [MAX_ITEMS]
    );

    const results = [];
    for (const row of pending.rows) {
        if (timeLeft() < 500) break;
        try {
            const r = await refreshShipment(row.id, 'poll');
            results.push({ shipmentId: row.id, ok: true, status: r?.status });
        } catch (err) {
            results.push({ shipmentId: row.id, ok: false, error: err.message });
        }
    }

    let orphanResults = [];
    let expiredCount = 0;
    let emailsSent = 0;
    let deliveredEmailsSent = 0;
    let paymentsRecovered = 0;

    if (timeLeft() > 1000) {
        orphanResults = await recoverOrphanShipments(5).catch((err) => {
            logger.error({ err }, '[Shipping maintenance] Error recuperando envíos huérfanos');
            return [];
        });
    }
    // Antes de expirar: un pedido pagado cuyo webhook se perdió no se cancela.
    if (timeLeft() > 2000) {
        paymentsRecovered = await reconcilePendingPayments({ limit: 10, timeLeft }).catch((err) => {
            logger.error({ err }, '[Shipping maintenance] Error conciliando pagos pendientes');
            return 0;
        });
    }
    if (timeLeft() > 500) {
        expiredCount = await expireAbandonedOrders(48).catch((err) => {
            logger.error({ err }, '[Shipping maintenance] Error expirando órdenes abandonadas');
            return 0;
        });
    }
    if (timeLeft() > 500) {
        emailsSent = await retryPendingConfirmationEmails(10).catch((err) => {
            logger.error({ err }, '[Shipping maintenance] Error reintentando emails de confirmación');
            return 0;
        });
    }
    // Correos de "entregado" que fallaron (Resend caído, por ejemplo).
    if (timeLeft() > 500) {
        deliveredEmailsSent = await retryDeliveredEmails(5).catch((err) => {
            logger.error({ err }, '[Shipping maintenance] Error reintentando correos de entregado');
            return 0;
        });
    }

    const summary = {
        processed: results.length,
        failed: results.filter((r) => !r.ok).length,
        orphansRecovered: orphanResults.filter((r) => r.action === 'adopted').length,
        orphansMarkedError: orphanResults.filter((r) => r.action === 'marked_error').length,
        paymentsRecovered,
        ordersExpired: expiredCount,
        confirmationEmailsSent: emailsSent,
        deliveredEmailsSent,
        durationMs: Date.now() - startedAt,
    };
    logSystemAudit('poll', 'shipments', 'refresh-all', summary).catch(() => {});

    return { ...summary, results, orphanResults };
}

// ─── POST /api/shipping/refresh-all (admin) ────────────────────────────────
// Botón manual del panel /admin/envios.

shippingRouter.post('/refresh-all', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const data = await runShippingMaintenance();
        return res.json({ success: true, data });
    } catch (err) {
        logger.error({ err }, '[POST /api/shipping/refresh-all] Error:');
        return res.status(500).json({ success: false, error: 'Error al refrescar envíos' });
    }
});

// ─── POST /api/shipping/cron-refresh-all (sistema) ─────────────────────────
// Disparador externo programado (scheduler fuera de Vercel: GitHub Actions,
// cron-job.org, etc.). Protegido con CRON_SECRET server-to-server, NO con
// sesión de admin — mismo patrón que /api/mercadolibre/cron-sync. Reutiliza
// exactamente la misma lógica que el botón del panel.

shippingRouter.post('/cron-refresh-all', async (req, res) => {
    const secret = process.env.CRON_SECRET;
    if (!secret) {
        return res.status(503).json({ success: false, error: 'CRON_SECRET no configurado' });
    }
    const provided = String((req.get('authorization') || '').replace(/^Bearer\s+/i, ''));
    const expected = Buffer.from(secret);
    const given = Buffer.from(provided);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
        return res.sendStatus(401);
    }

    try {
        const data = await runShippingMaintenance();
        return res.json({ success: true, data });
    } catch (err) {
        logger.error({ err }, '[POST /api/shipping/cron-refresh-all] Error:');
        return res.status(500).json({ success: false, error: 'Error al refrescar envíos' });
    }
});

// ─── GET /api/shipping/stuck (admin) ───────────────────────────────────────
// Envíos que exceden el SLA esperado por estado (red de seguridad operativa:
// detecta guías que el 3PL dejó estancadas sin que nadie lo note).

const STUCK_SLA_BY_STATUS = {
    created: 24,            // sin guía asignada tras 1 día
    pickup_requested: 48,   // sin recolección tras 2 días
    in_transit: 24 * 7,     // en tránsito más de 7 días
};

shippingRouter.get('/stuck', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const statuses = Object.keys(STUCK_SLA_BY_STATUS);
        const placeholders = statuses.map(() => '?').join(', ');
        const result = await query(
            `SELECT s.id, s.status, s.guide_number, s.delivery_company_name, s.created_at,
                    s.tracking_updated_at, o.reference, o.customer_name, o.shipping_city
             FROM shipments s JOIN customer_orders o ON o.id = s.order_id
             WHERE s.status IN (${placeholders})
             ORDER BY COALESCE(s.tracking_updated_at, s.created_at) ASC`,
            statuses
        );

        const now = Date.now();
        const stuck = result.rows
            .map((row) => {
                const reference = new Date(row.tracking_updated_at || row.created_at);
                const ageHours = (now - reference.getTime()) / (1000 * 60 * 60);
                const slaHours = STUCK_SLA_BY_STATUS[row.status];
                return { ...row, ageHours: Math.round(ageHours), slaHours };
            })
            .filter((row) => row.ageHours > row.slaHours);

        return res.json({ success: true, data: stuck });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping/stuck] Error:');
        return res.status(500).json({ success: false, error: 'Error al calcular envíos estancados' });
    }
});

// ─── GET /api/shipping/custody-summary (admin) ─────────────────────────────
// Franja de /admin/envios: cuántos pedidos están en bodega, con la
// transportadora, entregados sin confirmar y reportados como no recibidos.

shippingRouter.get('/custody-summary', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        return res.json({ success: true, data: await custodySummary() });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping/custody-summary] Error:');
        return res.status(500).json({ success: false, error: 'Error al calcular la custodia de los pedidos' });
    }
});

// ─── GET /api/shipping/deliveries (admin) ──────────────────────────────────
// Pestaña "Entregas": ?filter=unconfirmed (por defecto) | not_received | confirmed.

shippingRouter.get('/deliveries', authenticateToken, requireRole('admin'),
    [queryValidator('filter').optional().isIn(['unconfirmed', 'not_received', 'confirmed']).withMessage('Filtro inválido')],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });
        try {
            const rows = await listDeliveries(req.query.filter || 'unconfirmed');
            return res.json({ success: true, data: rows });
        } catch (err) {
            logger.error({ err }, '[GET /api/shipping/deliveries] Error:');
            return res.status(500).json({ success: false, error: 'Error al listar las entregas' });
        }
    }
);

// ─── PATCH /api/shipping/:id/receipt (admin) ───────────────────────────────
// El equipo registra lo que el cliente dijo por WhatsApp o teléfono:
// { status: 'confirmed' | 'not_received', note? }.

shippingRouter.patch('/:id/receipt',
    authenticateToken, requireRole('admin'),
    [
        body('status').isIn(['confirmed', 'not_received']).withMessage('Respuesta inválida'),
        body('note').optional({ values: 'falsy' }).isString().isLength({ max: 500 }).withMessage('El comentario es muy largo'),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });
        try {
            const data = await recordReceipt({
                shipmentId: Number(req.params.id),
                received: req.body.status === 'confirmed',
                note: req.body.note,
                source: 'admin',
                actorUserId: req.user.id,
            });
            return res.json({ success: true, data });
        } catch (err) {
            if (err instanceof ReceiptError) return res.status(err.status).json({ success: false, code: err.code, error: err.message });
            logger.error({ err }, '[PATCH /api/shipping/:id/receipt] Error:');
            return res.status(500).json({ success: false, error: 'Error al registrar el recibido' });
        }
    }
);

// ─── PUT /api/shipping/:id/cancel (admin) ──────────────────────────────────

shippingRouter.put('/:id/cancel', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const shipmentResult = await query(`SELECT * FROM shipments WHERE id = ?`, [req.params.id]);
        if (!shipmentResult.rows.length) return res.status(404).json({ success: false, error: 'Envío no encontrado' });
        const shipment = shipmentResult.rows[0];

        if (shipment.mp_code) {
            await cancelSending(shipment.mp_code);
        }
        // Envia anula la guía y devuelve el saldo si la transportadora aún no la recogió.
        if (shipment.provider === 'envia' && shipment.guide_number) {
            const target = parseEnviaCompanyId(shipment.delivery_company_id);
            if (target) await cancelEnviaLabel({ carrier: target.carrier, trackingNumber: shipment.guide_number });
        }

        await query(`UPDATE shipments SET status = 'cancelled' WHERE id = ?`, [shipment.id]);
        await query(`UPDATE customer_orders SET status = 'processing' WHERE id = ? AND status = 'shipped'`, [shipment.order_id]);
        await logAudit(req.user.id, 'cancel', 'shipments', shipment.id, { mpCode: shipment.mp_code, provider: shipment.provider });

        // La API de Inter no documenta anulación: se cancela localmente y el admin
        // debe anular la pre-guía en el portal de Inter (o dejarla vencer).
        const warning = shipment.provider === 'interrapidisimo'
            ? `Anule la guía ${shipment.guide_number} en el portal de Interrapidísimo; la API no permite anularla.`
            : null;
        return res.json({ success: true, data: { id: shipment.id, status: 'cancelled', warning } });
    } catch (err) {
        return handleMipaqueteError(res, err, 'Error al cancelar el envío');
    }
});

// ─── PATCH /api/shipping/:id/status (admin, solo envíos manuales) ──────────
// Los envíos manuales (dispatch-manual) no tienen tracking automático: el admin
// cierra el ciclo aquí. Los envíos Mipaquete NO se tocan por esta vía — su
// estado lo gobierna el tracking (refresh/webhook) para no desincronizarlos.

shippingRouter.patch('/:id/status',
    authenticateToken, requireRole('admin'),
    [body('status').isIn(['delivered', 'returned', 'cancelled']).withMessage('Estado inválido')],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        try {
            const result = await query(
                `UPDATE shipments SET status = ?
                 WHERE id = ? AND delivery_company_id = 'manual'
                 RETURNING id, order_id, status`,
                [req.body.status, req.params.id]
            );
            if (!result.rows.length) {
                return res.status(404).json({ success: false, error: 'Envío manual no encontrado (los envíos Mipaquete se actualizan por tracking)' });
            }
            const shipment = result.rows[0];

            if (req.body.status === 'delivered') {
                // Igual que el sondeo de las transportadoras: un pedido que ya estaba
                // entregado (el cliente confirmó antes, o se marcó en Pedidos) también
                // pasa por el aviso, que guarda la fecha de entrega y no repite correos.
                const delivered = await query(
                    `UPDATE customer_orders SET status = 'delivered' WHERE id = ? AND status NOT IN ('cancelled','refunded')
                     RETURNING id`,
                    [shipment.order_id]
                );
                if (delivered.rows.length) notifyDelivered(shipment.id);
            } else if (req.body.status === 'cancelled') {
                await query(`UPDATE customer_orders SET status = 'processing' WHERE id = ? AND status = 'shipped'`, [shipment.order_id]);
            }

            await logAudit(req.user.id, 'update', 'shipments', shipment.id, { status: req.body.status, manual: true });
            return res.json({ success: true, data: shipment });
        } catch (err) {
            logger.error({ err }, '[PATCH /api/shipping/:id/status] Error:');
            return res.status(500).json({ success: false, error: 'Error al actualizar el estado del envío' });
        }
    }
);

// ─── PATCH /api/shipping/:id/reconcile (admin) ─────────────────────────────

shippingRouter.patch('/:id/reconcile', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const result = await query(
            `UPDATE shipments SET cod_reconciled = 1, cod_reconciled_at = datetime('now')
             WHERE id = ? AND payment_mode = 'cod' RETURNING id`,
            [req.params.id]
        );
        if (!result.rows.length) return res.status(404).json({ success: false, error: 'Envío COD no encontrado' });
        await logAudit(req.user.id, 'reconcile', 'shipments', req.params.id, {});
        return res.json({ success: true, data: { id: Number(req.params.id), cod_reconciled: true } });
    } catch (err) {
        logger.error({ err }, '[PATCH /api/shipping/:id/reconcile] Error:');
        return res.status(500).json({ success: false, error: 'Error al conciliar el recaudo' });
    }
});

// ─── GET /api/shipping (admin) ─────────────────────────────────────────────

shippingRouter.get('/', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        const { status, paymentMode, codPending, limit = 50, offset = 0 } = req.query;
        let sql = `
            SELECT s.*, o.reference, o.customer_name, o.customer_email, o.shipping_city, o.status AS order_status
            FROM shipments s JOIN customer_orders o ON o.id = s.order_id
            WHERE 1=1
        `;
        const params = [];
        if (status) { sql += ' AND s.status = ?'; params.push(status); }
        if (paymentMode) { sql += ' AND s.payment_mode = ?'; params.push(paymentMode); }
        if (codPending === '1') { sql += ` AND s.payment_mode = 'cod' AND s.status = 'delivered' AND s.cod_reconciled = 0`; }
        sql += ' ORDER BY s.created_at DESC LIMIT ? OFFSET ?';
        params.push(Number(limit), Number(offset));

        const result = await query(sql, params);
        // custody: quién tiene el paquete (dobleyo, carrier, customer, review, returned).
        return res.json({ success: true, data: withCustody(result.rows) });
    } catch (err) {
        logger.error({ err }, '[GET /api/shipping] Error:');
        return res.status(500).json({ success: false, error: 'Error al listar envíos' });
    }
});

// ─── GET /api/shipping/health (admin) ──────────────────────────────────────

shippingRouter.get('/health', authenticateToken, requireRole('admin'), async (req, res) => {
    const [mipaquete, interrapidisimo, envia] = await Promise.all([mipaqueteHealthCheck(), interHealthCheck(), enviaHealthCheck()]);
    const ok = mipaquete.ok || interrapidisimo.ok || envia.ok;
    return res.status(ok ? 200 : 503).json({ success: ok, data: { ok, mipaquete, interrapidisimo, envia } });
});

// ─── POST /api/shipping/setup-webhook (admin, one-shot) ────────────────────

shippingRouter.post('/setup-webhook', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        if (!WEBHOOK_TOKEN) {
            return res.status(503).json({ success: false, error: 'MIPAQUETE_WEBHOOK_TOKEN no configurado' });
        }
        const webhookUrl = `${SITE_URL}/api/shipping/webhook?token=${WEBHOOK_TOKEN}`;
        const result = await registerWebhook({ guidesUrl: webhookUrl, statesUrl: webhookUrl });
        return res.json({ success: true, data: result });
    } catch (err) {
        return handleMipaqueteError(res, err, 'Error al registrar el webhook');
    }
});

// ─── POST /api/shipping/webhook (público, protegido por token) ────────────
// Trigger-don't-trust: el payload nunca se usa para escribir estado; solo
// dispara una re-consulta autenticada contra la API de Mipaquete.

shippingRouter.post('/webhook', webhookLimiter, async (req, res) => {
    try {
        if (!WEBHOOK_TOKEN) {
            logger.error('[Shipping webhook] MIPAQUETE_WEBHOOK_TOKEN no configurado');
            return res.sendStatus(500);
        }
        const provided = String(req.query.token || '');
        const expected = Buffer.from(WEBHOOK_TOKEN);
        const given = Buffer.from(provided);
        if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
            return res.sendStatus(401);
        }

        const payload = req.body || {};
        // Buscar mpCode en cualquier nivel razonable del payload (no documentado oficialmente)
        const mpCode = payload.mpCode || payload.mp_code || payload.data?.mpCode || payload.data?.mp_code;

        if (mpCode) {
            const shipmentResult = await query(`SELECT id FROM shipments WHERE mp_code = ?`, [String(mpCode)]);
            if (shipmentResult.rows.length) {
                const shipmentId = shipmentResult.rows[0].id;
                await query(
                    `INSERT INTO shipment_events (shipment_id, source, raw_payload) VALUES (?, 'webhook', ?)`,
                    [shipmentId, JSON.stringify(payload).slice(0, 8000)]
                );
                // Re-consultar con nuestro apikey; nunca confiar en el contenido del webhook.
                // Después de responder (waitUntil): Mipaquete no espera el refresco.
                runInBackground(refreshShipment(shipmentId, 'webhook'), `el refresco del envío ${shipmentId} (webhook Mipaquete)`);
            }
        }

        return res.sendStatus(200);
    } catch (err) {
        logger.error({ err }, '[Shipping webhook] Error:');
        return res.sendStatus(200); // acusar recibo siempre; no bloquear reintentos de Mipaquete
    }
});

// ─── POST /api/shipping/envia/setup-webhook (admin, one-shot) ──────────────

shippingRouter.post('/envia/setup-webhook', authenticateToken, requireRole('admin'), async (req, res) => {
    try {
        if (!ENVIA_WEBHOOK_TOKEN) {
            return res.status(503).json({ success: false, error: 'ENVIA_WEBHOOK_TOKEN no configurado' });
        }
        const result = await registerEnviaWebhook(`${SITE_URL}/api/shipping/envia/webhook?token=${ENVIA_WEBHOOK_TOKEN}`);
        // El aviso queda en la cuenta de Envia del modo activo: en 'sandbox' no
        // llegan avisos de guías reales y hay que registrarlo otra vez en 'production'.
        await logAudit(req.user.id, 'create', 'envia_webhook', null, { environment: enviaEnvironment() });
        return res.json({ success: true, data: { webhook: result, environment: enviaEnvironment() } });
    } catch (err) {
        return handleMipaqueteError(res, err, 'Error al registrar el webhook de Envia.com');
    }
});

// ─── POST /api/shipping/envia/webhook (público, protegido por token) ───────
// Mismo criterio que el de Mipaquete: el payload solo dispara una re-consulta
// autenticada a /ship/generaltrack/, nunca escribe estado por sí mismo.

shippingRouter.post('/envia/webhook', webhookLimiter, async (req, res) => {
    try {
        if (!ENVIA_WEBHOOK_TOKEN) {
            logger.error('[Envia webhook] ENVIA_WEBHOOK_TOKEN no configurado');
            return res.sendStatus(500);
        }
        const expected = Buffer.from(ENVIA_WEBHOOK_TOKEN);
        const given = Buffer.from(String(req.query.token || ''));
        if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
            return res.sendStatus(401);
        }

        const payload = req.body || {};
        const trackingNumber = payload.trackingNumber || payload.data?.trackingNumber;
        if (trackingNumber) {
            const shipmentResult = await query(
                `SELECT id FROM shipments WHERE provider = 'envia' AND guide_number = ?`,
                [String(trackingNumber)]
            );
            if (shipmentResult.rows.length) {
                const shipmentId = shipmentResult.rows[0].id;
                await query(
                    `INSERT INTO shipment_events (shipment_id, source, raw_payload) VALUES (?, 'webhook', ?)`,
                    [shipmentId, JSON.stringify(payload).slice(0, 8000)]
                );
                // Envia espera la respuesta 8 segundos y reintenta si no llega: se
                // responde ya y el refresco (con el posible correo de entregado)
                // termina después con waitUntil.
                runInBackground(refreshShipment(shipmentId, 'webhook'), `el refresco del envío ${shipmentId} (webhook Envia)`);
            }
        }

        return res.sendStatus(200);
    } catch (err) {
        logger.error({ err }, '[Envia webhook] Error:');
        return res.sendStatus(200);
    }
});
