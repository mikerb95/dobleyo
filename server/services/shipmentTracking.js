// Seguimiento de despachos: quién tiene el paquete, si ya le llegó al cliente
// y la consulta pública "Rastrea tu envío".
//
// - lookupTracking(): consulta pública por guía o referencia DY-... Nunca
//   devuelve nombre, dirección, productos ni valores del pedido.
// - handleShipmentDelivered(): la transportadora dio el envío por entregado.
//   Guarda la fecha y manda UN correo pidiendo confirmar el recibido.
// - recordReceipt(): el cliente (Mi cuenta o enlace del correo) o el equipo
//   registran si el pedido llegó.
// - Conteos y listados para el panel /admin/envios.
//
// Las reglas de etapas y custodia viven en server/utils/shipmentJourney.js.
import { query } from '../db.js';
import { logger } from '../logger.js';
import { logAudit, logSystemAudit } from './audit.js';
import { sendOrderDeliveredEmail } from './email.js';
import { notifyReceiptProblem } from './alerts.js';
import { trackingUrlForGuide } from './interrapidisimo.js';
import { runInBackground } from '../utils/background.js';
import { verifyReceiptToken } from '../utils/trackingLink.js';
import { hasAccountSql } from './guestOrders.js';
import {
    TRACKABLE_SHIPMENT_STATUSES,
    custodyOf,
    deliveryIssue,
    isFinalStage,
    journeyStage,
    journeyStep,
    parseTrackingQuery,
    receiptActions,
    sortEventsDesc,
    toIsoDate,
} from '../utils/shipmentJourney.js';

/** Minutos sin noticias de la transportadora antes de volver a consultarla desde la página pública. */
export const STALE_MINUTES = 10;
/** Cuánto espera la consulta pública a la transportadora antes de responder con lo que ya hay. */
const REFRESH_WAIT_MS = 4000;
/** Días después de la entrega en los que se reintenta un correo de entregado que falló. */
const DELIVERED_EMAIL_RETRY_DAYS = 3;

const utc = (raw) => toIsoDate(raw, { assumeUtc: true });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ReceiptError extends Error {
    constructor(code, message, status = 409) {
        super(message);
        this.code = code;
        this.status = status;
    }
}

// ─── Lectura ─────────────────────────────────────────────────────────────────

const SHIPMENT_COLUMNS = `
    s.id AS shipment_id, s.provider, s.status, s.guide_number, s.mp_code,
    s.delivery_company_name, s.tracking_url, s.tracking_updated_at, s.created_at AS shipment_created_at,
    s.delivered_at, s.delivery_email_sent_at, s.receipt_status, s.receipt_at, s.receipt_source, s.receipt_note`;

const ORDER_COLUMNS = `
    o.id AS order_id, o.reference, o.status AS order_status, o.user_id,
    o.customer_name, o.customer_email, o.shipping_city, o.shipping_department, o.currency`;

/** Envío (el vigente primero) y pedido a partir de la referencia DY-... */
async function loadByReference(reference) {
    const result = await query(
        `SELECT ${ORDER_COLUMNS}, ${SHIPMENT_COLUMNS}
         FROM customer_orders o
         LEFT JOIN shipments s ON s.id = (
             SELECT s2.id FROM shipments s2 WHERE s2.order_id = o.id
             ORDER BY CASE WHEN s2.status IN ('cancelled','error') THEN 1 ELSE 0 END, s2.id DESC
             LIMIT 1)
         WHERE o.reference = ?`,
        [reference]
    );
    return result.rows[0] || null;
}

/** Envío por número de guía. Si una guía se repite, gana el envío vigente más reciente. */
async function loadByGuide(guideNumber) {
    const result = await query(
        `SELECT ${ORDER_COLUMNS}, ${SHIPMENT_COLUMNS}
         FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE s.guide_number = ? OR UPPER(REPLACE(s.guide_number, ' ', '')) = ?
         ORDER BY CASE WHEN s.status IN ('cancelled','error') THEN 1 ELSE 0 END, s.id DESC
         LIMIT 1`,
        [guideNumber, guideNumber]
    );
    return result.rows[0] || null;
}

async function loadEvents(shipmentId) {
    if (!shipmentId) return [];
    const result = await query(
        `SELECT update_state, description, event_date, created_at
         FROM shipment_events
         WHERE shipment_id = ? AND update_state IS NOT NULL
         ORDER BY id DESC
         LIMIT 60`,
        [shipmentId]
    );
    return result.rows;
}

/** Enlace a la página de la transportadora, si se conoce. */
function carrierTrackingUrl(row) {
    if (row.tracking_url) return row.tracking_url;
    if (row.provider === 'interrapidisimo' && row.guide_number) return trackingUrlForGuide(row.guide_number);
    return null;
}

/**
 * Vista pública de un envío. `withReceipt` agrega la referencia, el recibido y
 * las acciones del cliente: solo para el dueño (Mi cuenta) o quien trae la
 * clave del correo.
 */
export function buildTrackingView(row, events, { withReceipt = false, voided = false, now = Date.now() } = {}) {
    const sorted = sortEventsDesc(events);
    const last = sorted[0] || null;
    const stage = voided
        ? 'voided'
        : journeyStage({ shipmentStatus: row.status, orderStatus: row.order_status, receiptStatus: row.receipt_status, lastEvent: last });

    // Sin la clave del correo no se revela si el cliente reportó que no le llegó:
    // la custodia pública solo usa la confirmación (que ya se ve como "entregado").
    const publicReceipt = withReceipt ? row.receipt_status : (row.receipt_status === 'confirmed' ? 'confirmed' : null);

    const view = {
        stage,
        step: voided ? -1 : journeyStep(stage),
        final: voided || isFinalStage(stage),
        custody: voided ? null : custodyOf({ shipmentStatus: row.status, orderStatus: row.order_status, receiptStatus: publicReceipt }),
        carrier: row.delivery_company_name || null,
        guideNumber: row.guide_number || null,
        carrierTrackingUrl: carrierTrackingUrl(row),
        destination: [row.shipping_city, row.shipping_department].filter(Boolean).join(', ') || null,
        issue: voided ? null : deliveryIssue(last, row.status),
        events: sorted.map((ev) => ({
            title: ev.update_state,
            detail: ev.description || null,
            date: toIsoDate(ev.event_date) || utc(ev.created_at),
        })),
        updatedAt: utc(row.tracking_updated_at),
        deliveredAt: utc(row.delivered_at),
    };

    if (withReceipt) {
        view.reference = row.reference;
        view.receipt = { status: row.receipt_status || null, at: utc(row.receipt_at) };
        Object.assign(view, receiptActions({
            shipmentStatus: row.status,
            receiptStatus: row.receipt_status,
            orderStatus: row.order_status,
            deliveredAt: row.delivered_at,
            now,
        }));
    }
    return view;
}

/**
 * Vuelve a consultar a la transportadora si el dato tiene más de STALE_MINUTES.
 * La marca de tiempo se toma con un UPDATE condicional para que dos visitas
 * simultáneas no consulten dos veces. Espera hasta REFRESH_WAIT_MS; si la
 * transportadora tarda más, responde con lo que hay y el refresco termina en
 * segundo plano. Devuelve true si alcanzó a terminar.
 */
async function refreshIfStale(row, refresh) {
    if (!refresh || !row?.shipment_id || !TRACKABLE_SHIPMENT_STATUSES.includes(row.status)) return false;
    const pollable = row.mp_code || (['interrapidisimo', 'envia'].includes(row.provider) && row.guide_number);
    if (!pollable) return false;

    const claim = await query(
        `UPDATE shipments SET tracking_updated_at = datetime('now')
         WHERE id = ? AND status IN ('created','pickup_requested','in_transit')
           AND (tracking_updated_at IS NULL OR tracking_updated_at <= datetime('now', ?))
         RETURNING id`,
        [row.shipment_id, `-${STALE_MINUTES} minutes`]
    );
    if (!claim.rows.length) return false;

    const task = Promise.resolve().then(() => refresh(row.shipment_id, 'poll'));
    runInBackground(task, 'el refresco del seguimiento público');
    return Promise.race([
        task.then(() => true, () => false),
        sleep(REFRESH_WAIT_MS).then(() => false),
    ]);
}

/** Envíos de Mi cuenta que se refrescan por visita (los más recientes en curso). */
const ACCOUNT_REFRESH_MAX = 3;

/**
 * Mi cuenta: refresca con la transportadora los envíos en curso de estos
 * pedidos cuyo dato tenga más de STALE_MINUTES, igual que la página pública.
 * Así el cliente ve el estado real aunque el aviso de la transportadora no
 * llegue o el mantenimiento programado se salte una ejecución. Los envíos se
 * consultan en paralelo y la espera total no pasa de REFRESH_WAIT_MS. Nunca lanza.
 * @param {number[]} orderIds
 * @param {Function} refresh  refreshShipment(id, source) del router de envíos.
 * @returns {Promise<number>} Cuántos refrescos alcanzaron a terminar.
 */
export async function refreshStaleShipmentsForOrders(orderIds, refresh) {
    if (!refresh || !orderIds?.length) return 0;
    try {
        const ph = orderIds.map(() => '?').join(', ');
        const statuses = TRACKABLE_SHIPMENT_STATUSES.map(() => '?').join(', ');
        const result = await query(
            `SELECT id AS shipment_id, status, mp_code, provider, guide_number
             FROM shipments
             WHERE order_id IN (${ph}) AND status IN (${statuses})
               AND (tracking_updated_at IS NULL OR tracking_updated_at <= datetime('now', ?))
             ORDER BY id DESC
             LIMIT ${ACCOUNT_REFRESH_MAX}`,
            [...orderIds, ...TRACKABLE_SHIPMENT_STATUSES, `-${STALE_MINUTES} minutes`]
        );
        const done = await Promise.all(result.rows.map((row) => refreshIfStale(row, refresh).catch(() => false)));
        return done.filter(Boolean).length;
    } catch (err) {
        logger.error({ err }, '[Tracking] No se pudo refrescar el seguimiento de Mi cuenta');
        return 0;
    }
}

/**
 * Consulta pública por guía o referencia.
 * @param {string} input   Lo que escribió el cliente.
 * @param {object} opts
 * @param {Function} [opts.refresh]  refreshShipment(id, source) del router de envíos.
 * @param {string}   [opts.key]      Clave del correo (habilita recibido sin sesión).
 * @param {number}   [opts.userId]   Usuario con sesión (habilita recibido si es el dueño).
 * @returns {{ status: number, code?: string, data?: object }}
 */
export async function lookupTracking(input, { refresh, key, userId } = {}) {
    const parsed = parseTrackingQuery(input);
    if (!parsed) return { status: 422, code: 'invalid' };

    const load = () => (parsed.kind === 'reference' ? loadByReference(parsed.code) : loadByGuide(parsed.code));
    let row = await load();
    if (!row) return { status: 404, code: 'not_found' };

    if (await refreshIfStale(row, refresh)) row = (await load()) || row;

    // La referencia sola no habilita acciones: puede ser una de las antiguas,
    // con pocos bits aleatorios. Hace falta la clave del correo o ser el dueño.
    const owner = userId != null && row.user_id != null && Number(row.user_id) === Number(userId);
    const withReceipt = parsed.kind === 'reference' && (owner || verifyReceiptToken(row.reference, key));
    const voided = parsed.kind === 'guide' && ['cancelled', 'error'].includes(row.status);

    const events = await loadEvents(row.shipment_id);
    const data = buildTrackingView(row, events, { withReceipt, voided });
    data.kind = parsed.kind;
    return { status: 200, data };
}

// ─── Entrega y correo ────────────────────────────────────────────────────────

/**
 * La transportadora (o el equipo, en envíos manuales) marcó el envío como
 * entregado. Guarda la fecha y manda el correo de confirmación una sola vez:
 * el UPDATE condicional sobre delivery_email_sent_at evita duplicados aunque
 * el webhook y el sondeo detecten la entrega a la vez. Si el correo falla, la
 * marca se libera para que el mantenimiento lo reintente.
 */
export async function handleShipmentDelivered(shipmentId) {
    await query(
        `UPDATE shipments SET delivered_at = COALESCE(delivered_at, datetime('now')) WHERE id = ?`,
        [shipmentId]
    );
    return sendDeliveredEmailOnce(shipmentId);
}

async function sendDeliveredEmailOnce(shipmentId) {
    const claim = await query(
        `UPDATE shipments SET delivery_email_sent_at = datetime('now')
         WHERE id = ? AND delivery_email_sent_at IS NULL
           AND (receipt_status IS NULL OR receipt_status <> 'confirmed')
         RETURNING id`,
        [shipmentId]
    );
    if (!claim.rows.length) return { sent: false, reason: 'already_handled' };

    const result = await query(
        `SELECT s.guide_number, s.delivery_company_name, s.delivered_at,
                o.reference, o.customer_name, o.customer_email, o.status AS order_status,
                o.lang, ${hasAccountSql('o')} AS has_account
         FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE s.id = ?`,
        [shipmentId]
    );
    const row = result.rows[0];
    // Sin correo o pedido anulado: no hay a quién escribirle. La marca se queda.
    if (!row?.customer_email || ['cancelled', 'refunded'].includes(row.order_status)) {
        return { sent: false, reason: 'no_recipient' };
    }

    const sent = await sendOrderDeliveredEmail(row.customer_email, row.customer_name, {
        reference: row.reference,
        guideNumber: row.guide_number,
        deliveryCompanyName: row.delivery_company_name,
        deliveredAt: row.delivered_at,
        lang: row.lang,
        hasAccount: Boolean(Number(row.has_account)),
    });
    // Destinatario bloqueado por un rebote o una queja previa: reintentar no
    // cambia nada, así que la marca se queda.
    if (sent?.skipped) {
        logger.warn({ shipmentId, reference: row.reference }, '[Tracking] Correo de entregado omitido: destinatario en lista de supresión');
        return { sent: false, reason: 'suppressed' };
    }
    if (!sent?.success) {
        await query(`UPDATE shipments SET delivery_email_sent_at = NULL WHERE id = ?`, [shipmentId]);
        logger.error({ shipmentId, reference: row.reference, error: sent?.error }, '[Tracking] No salió el correo de entregado; se reintenta en el mantenimiento');
        return { sent: false, reason: 'send_failed' };
    }
    return { sent: true };
}

/**
 * ¿El pedido tiene un envío vigente (no anulado)? Con envío, el único correo de
 * entregado es el de este módulo, que pide confirmar el recibido y sale cuando
 * la transportadora o Envíos lo dan por entregado. Pedidos y el asistente no
 * mandan el correo de estado "entregado" en ese caso, para no duplicarlo.
 */
export async function orderHasLiveShipment(orderId) {
    const result = await query(
        `SELECT 1 FROM shipments WHERE order_id = ? AND status NOT IN ('cancelled','error') LIMIT 1`,
        [orderId]
    );
    return result.rows.length > 0;
}

/** Atajo para las rutas: corre el aviso de entrega después de responder. */
export function notifyShipmentDelivered(shipmentId) {
    if (!shipmentId) return;
    runInBackground(handleShipmentDelivered(shipmentId), 'el aviso de pedido entregado');
}

/**
 * Mantenimiento: correos de entregado que fallaron en los últimos días.
 * Devuelve cuántos salieron.
 */
export async function retryDeliveredEmails(limit = 10) {
    const pending = await query(
        `SELECT s.id FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE s.status = 'delivered' AND s.delivery_email_sent_at IS NULL
           AND (s.receipt_status IS NULL OR s.receipt_status <> 'confirmed')
           AND s.delivered_at >= datetime('now', ?)
           AND o.status NOT IN ('cancelled','refunded')
         ORDER BY s.delivered_at ASC
         LIMIT ?`,
        [`-${DELIVERED_EMAIL_RETRY_DAYS} days`, limit]
    );
    let sent = 0;
    for (const { id } of pending.rows) {
        const r = await sendDeliveredEmailOnce(id).catch((err) => {
            logger.error({ err, shipmentId: id }, '[Tracking] Error reintentando el correo de entregado');
            return null;
        });
        if (r?.sent) sent++;
    }
    return sent;
}

// ─── Recibido ────────────────────────────────────────────────────────────────

/**
 * Registra la respuesta sobre la entrega.
 * @param {object} p
 * @param {string}  p.reference
 * @param {boolean} p.received     true = lo recibió; false = no le llegó.
 * @param {string}  p.source       'account' | 'email' | 'admin'
 * @param {string}  [p.note]       Comentario (máx. 500 caracteres).
 * @param {number}  [p.ownerId]    Si viene, el pedido debe ser de este usuario.
 * @param {number}  [p.actorUserId] Para la auditoría.
 * @param {number}  [p.shipmentId] El equipo responde sobre un envío concreto.
 */
export async function recordReceipt({ reference, received, source, note = null, ownerId = null, actorUserId = null, shipmentId = null }) {
    let row;
    if (shipmentId) {
        const result = await query(
            `SELECT ${ORDER_COLUMNS}, ${SHIPMENT_COLUMNS}
             FROM shipments s JOIN customer_orders o ON o.id = s.order_id
             WHERE s.id = ?`,
            [shipmentId]
        );
        row = result.rows[0] || null;
    } else {
        row = reference ? await loadByReference(reference) : null;
    }
    if (!row) throw new ReceiptError('not_found', 'Pedido no encontrado', 404);
    if (ownerId != null && Number(row.user_id) !== Number(ownerId)) throw new ReceiptError('not_found', 'Pedido no encontrado', 404);
    if (!row.shipment_id || ['cancelled', 'error'].includes(row.status)) {
        throw new ReceiptError('not_shipped', 'El pedido todavía no ha salido de la bodega');
    }

    const isAdmin = source === 'admin';
    const { canConfirm, canReport } = receiptActions({
        shipmentStatus: row.status,
        receiptStatus: row.receipt_status,
        orderStatus: row.order_status,
        // El equipo puede registrar un reporte fuera de la ventana de días.
        deliveredAt: isAdmin ? null : row.delivered_at,
    });
    const cleanNote = note ? String(note).replace(/\s+/g, ' ').trim().slice(0, 500) || null : null;
    const audit = (action, details) => (actorUserId
        ? logAudit(actorUserId, action, 'shipments', row.shipment_id, details)
        : logSystemAudit(action, 'shipments', row.shipment_id, details));

    if (received) {
        if (row.receipt_status === 'confirmed') return { status: 'confirmed', at: utc(row.receipt_at), already: true };
        if (!canConfirm) throw new ReceiptError('not_allowed', 'Este pedido todavía no se puede confirmar como recibido');

        const updated = await query(
            `UPDATE shipments SET receipt_status = 'confirmed', receipt_at = datetime('now'),
                    receipt_source = ?, receipt_note = COALESCE(?, receipt_note)
             WHERE id = ? AND (receipt_status IS NULL OR receipt_status = 'not_received')
             RETURNING receipt_at`,
            [source, cleanNote, row.shipment_id]
        );
        if (!updated.rows.length) return { status: 'confirmed', at: null, already: true };

        // Si llegó antes de que la transportadora lo reporte, el pedido igual queda entregado.
        await query(
            `UPDATE customer_orders SET status = 'delivered' WHERE id = ? AND status IN ('paid','processing','shipped')`,
            [row.order_id]
        );
        await audit('receipt_confirmed', { reference: row.reference, source, previous: row.receipt_status || null });
        return { status: 'confirmed', at: utc(updated.rows[0].receipt_at) };
    }

    if (row.receipt_status === 'not_received') return { status: 'not_received', at: utc(row.receipt_at), already: true };
    if (!canReport) throw new ReceiptError('not_allowed', 'Este pedido no se puede reportar como no recibido');

    const updated = await query(
        `UPDATE shipments SET receipt_status = 'not_received', receipt_at = datetime('now'),
                receipt_source = ?, receipt_note = ?
         WHERE id = ? AND receipt_status IS NULL
         RETURNING receipt_at`,
        [source, cleanNote, row.shipment_id]
    );
    if (!updated.rows.length) return { status: row.receipt_status, at: utc(row.receipt_at), already: true };

    notifyReceiptProblem({
        reference: row.reference,
        customerName: row.customer_name,
        guideNumber: row.guide_number,
        carrier: row.delivery_company_name,
        note: cleanNote,
    });
    await audit('receipt_not_received', { reference: row.reference, source, note: cleanNote });
    return { status: 'not_received', at: utc(updated.rows[0].receipt_at) };
}

// ─── Mi cuenta ───────────────────────────────────────────────────────────────

/**
 * Resumen del envío de cada pedido para Mi cuenta (ES/EN): transportadora,
 * guía, etapa, quién lo tiene y qué puede responder el cliente.
 * @param {Array<{id:number,status:string}>} orders
 * @returns {Promise<Map<number, object>>} order_id → resumen
 */
export async function shipmentSummariesForOrders(orders, { now = Date.now() } = {}) {
    const summaries = new Map();
    if (!orders?.length) return summaries;

    const orderIds = orders.map((o) => o.id);
    const ph = orderIds.map(() => '?').join(', ');
    const shipments = await query(
        `SELECT id, order_id, provider, status, guide_number, delivery_company_name, tracking_url,
                delivered_at, receipt_status, receipt_at
         FROM shipments WHERE order_id IN (${ph})
         ORDER BY CASE WHEN status IN ('cancelled','error') THEN 1 ELSE 0 END, id DESC`,
        orderIds
    );
    const byOrder = new Map();
    for (const s of shipments.rows) if (!byOrder.has(s.order_id)) byOrder.set(s.order_id, s);

    const shipmentIds = [...byOrder.values()].map((s) => s.id);
    const eventsByShipment = new Map();
    if (shipmentIds.length) {
        const ph2 = shipmentIds.map(() => '?').join(', ');
        const events = await query(
            `SELECT shipment_id, update_state, description, event_date, created_at FROM (
                 SELECT shipment_id, update_state, description, event_date, created_at,
                        ROW_NUMBER() OVER (PARTITION BY shipment_id ORDER BY id DESC) AS rn
                 FROM shipment_events
                 WHERE shipment_id IN (${ph2}) AND update_state IS NOT NULL
             ) WHERE rn <= 8`,
            shipmentIds
        );
        for (const ev of events.rows) {
            if (!eventsByShipment.has(ev.shipment_id)) eventsByShipment.set(ev.shipment_id, []);
            eventsByShipment.get(ev.shipment_id).push(ev);
        }
    }

    for (const order of orders) {
        const s = byOrder.get(order.id);
        if (!s) continue;
        const last = sortEventsDesc(eventsByShipment.get(s.id) || [])[0] || null;
        const stage = journeyStage({ shipmentStatus: s.status, orderStatus: order.status, receiptStatus: s.receipt_status, lastEvent: last });
        summaries.set(order.id, {
            status: s.status,
            stage,
            step: journeyStep(stage),
            custody: custodyOf({ shipmentStatus: s.status, orderStatus: order.status, receiptStatus: s.receipt_status }),
            carrier: s.delivery_company_name || null,
            guideNumber: s.guide_number || null,
            carrierTrackingUrl: carrierTrackingUrl(s),
            lastEvent: last ? { title: last.update_state, date: toIsoDate(last.event_date) || utc(last.created_at) } : null,
            issue: deliveryIssue(last, s.status),
            deliveredAt: utc(s.delivered_at),
            receipt: { status: s.receipt_status || null, at: utc(s.receipt_at) },
            ...receiptActions({
                shipmentStatus: s.status,
                receiptStatus: s.receipt_status,
                orderStatus: order.status,
                deliveredAt: s.delivered_at,
                now,
            }),
        });
    }
    return summaries;
}

// ─── Panel ───────────────────────────────────────────────────────────────────

/**
 * Conteos de la franja de custodia de /admin/envios. Cada recuadro lleva a un
 * filtro de la pestaña "Entregas" y usa su misma ventana (DELIVERY_FILTERS),
 * para que el número coincida con las filas.
 */
export async function custodySummary() {
    const result = await query(
        `SELECT
            (SELECT COUNT(*) FROM customer_orders o
              WHERE o.status IN ('paid','processing')
                AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id AND s.status NOT IN ('cancelled','error'))
            ) AS awaiting_dispatch,
            (SELECT COUNT(*) FROM shipments WHERE status IN ('created','pickup_requested')) AS awaiting_pickup,
            (SELECT COUNT(*) FROM shipments
              WHERE status = 'in_transit' AND (receipt_status IS NULL OR receipt_status <> 'confirmed')
            ) AS with_carrier,
            (SELECT COUNT(*) FROM shipments s JOIN customer_orders o ON o.id = s.order_id
              WHERE s.status = 'delivered' AND s.receipt_status IS NULL
                AND s.delivered_at >= datetime('now', '-60 days')
                AND o.status NOT IN ('cancelled','refunded')
            ) AS delivered_unconfirmed,
            (SELECT COUNT(*) FROM shipments s JOIN customer_orders o ON o.id = s.order_id
              WHERE s.receipt_status = 'not_received' AND o.status NOT IN ('cancelled','refunded')
            ) AS not_received,
            (SELECT COUNT(*) FROM shipments
              WHERE receipt_status = 'confirmed' AND receipt_at >= datetime('now', '-30 days')
            ) AS confirmed_30d`
    );
    const r = result.rows[0] || {};
    const n = (v) => Number(v) || 0;
    return {
        awaitingDispatch: n(r.awaiting_dispatch),
        awaitingPickup: n(r.awaiting_pickup),
        withCarrier: n(r.with_carrier),
        deliveredUnconfirmed: n(r.delivered_unconfirmed),
        notReceived: n(r.not_received),
        confirmed30d: n(r.confirmed_30d),
    };
}

const DELIVERY_FILTERS = {
    // Entregados por la transportadora en los últimos 60 días, sin respuesta del cliente.
    unconfirmed: {
        where: `s.status = 'delivered' AND s.receipt_status IS NULL AND s.delivered_at >= datetime('now', '-60 days')
                AND o.status NOT IN ('cancelled','refunded')`,
        order: 's.delivered_at DESC',
    },
    not_received: {
        where: `s.receipt_status = 'not_received' AND o.status NOT IN ('cancelled','refunded')`,
        order: 's.receipt_at DESC',
    },
    // Confirmados en los últimos 30 días, como el recuadro de la franja.
    confirmed: {
        where: `s.receipt_status = 'confirmed' AND s.receipt_at >= datetime('now', '-30 days')`,
        order: 's.receipt_at DESC',
    },
};

/** Listado de la pestaña "Entregas". */
export async function listDeliveries(filter = 'unconfirmed', { limit = 100 } = {}) {
    const f = DELIVERY_FILTERS[filter];
    if (!f) throw new ReceiptError('invalid_filter', 'Filtro inválido', 422);
    const result = await query(
        `SELECT s.id, s.status, s.guide_number, s.delivery_company_name, s.delivered_at,
                s.delivery_email_sent_at, s.receipt_status, s.receipt_at, s.receipt_source, s.receipt_note,
                o.reference, o.customer_name, o.customer_phone, o.shipping_city, o.status AS order_status
         FROM shipments s JOIN customer_orders o ON o.id = s.order_id
         WHERE ${f.where}
         ORDER BY ${f.order}
         LIMIT ?`,
        [Math.min(Math.max(Number(limit) || 100, 1), 200)]
    );
    return result.rows;
}

/** Agrega la custodia a filas de shipments que traen status, receipt_status y order_status. */
export function withCustody(rows) {
    return rows.map((r) => ({
        ...r,
        custody: custodyOf({ shipmentStatus: r.status, orderStatus: r.order_status, receiptStatus: r.receipt_status }),
    }));
}
