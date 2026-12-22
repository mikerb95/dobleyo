// Etapas visibles del viaje de un pedido y quién tiene el paquete en cada
// momento. Lógica pura, sin base de datos: la usan la consulta pública de
// /rastrea-tu-envio, Mi cuenta (ES/EN) y el panel /admin/envios.
//
// Glosario:
// - status del envío (shipments.status): lo que dice la transportadora.
// - receipt (shipments.receipt_status): lo que dice el cliente.
// - etapa: lo que se le muestra al cliente, combinando ambos.
// - custodia: quién tiene físicamente el paquete.

/** Estados del envío en los que la transportadora ya no lo va a mover. */
export const FINAL_SHIPMENT_STATUSES = ['delivered', 'returned', 'cancelled', 'error'];

/** Estados en los que vale la pena volver a consultar a la transportadora. */
export const TRACKABLE_SHIPMENT_STATUSES = ['created', 'pickup_requested', 'in_transit'];

/** Días después de la entrega en los que el cliente aún puede reportar que no le llegó. */
export const RECEIPT_REPORT_WINDOW_DAYS = 30;

/**
 * Pasos de la barra de progreso pública, en orden. Las etapas que no están
 * aquí (devuelto, cancelado, pago pendiente) se muestran como aviso, sin barra.
 */
export const JOURNEY_STEPS = ['preparing', 'label_created', 'in_transit', 'out_for_delivery', 'delivered'];

// Último tramo: el paquete salió en el vehículo de reparto. Se mira solo el
// nombre del estado (no la descripción): "Centro de distribución Bogotá" es
// una bodega, no el reparto.
const OUT_FOR_DELIVERY_RE = /reparto|out\s+for\s+delivery|^\s*(en\s+)?distribuci[oó]n\s*$|en\s+ruta\s+de\s+entrega|sali[oó]\s+a\s+(reparto|entrega)|on\s+delivery\s+vehicle/i;

// Disponible para que el cliente lo recoja en una oficina de la transportadora.
const AT_OFFICE_RE = /pickup\s+at\s+office|ready\s+for\s+pickup|disponible\s+(para\s+)?(recoger|retir|reclam)|para\s+reclamar|reclamar\s+en\s+oficina/i;

// Novedad en la entrega. Mismo criterio que isShippingIssueEvent de shipping.js.
const ISSUE_RE = /\bno\s+entregado\b|entrega\s+fallida|intentos?\s+de\s+entrega|novedad|error\s+en\s+la\s+direcci|no\s+entregable/i;
// Novedades que gestiona el equipo, no el cliente (pérdida, daño, rechazo, devolución).
const TEAM_ONLY_ISSUE_RE = /perdid|dañad|rechaz|devuel|devoluci|retorno|cancelad/i;

const eventTitle = (ev) => String(ev?.updateState ?? ev?.update_state ?? '').trim();
const eventText = (ev) => `${eventTitle(ev)} ${ev?.description ?? ''}`.trim();

/**
 * Convierte una fecha de la BD o de una transportadora a ISO 8601 (UTC).
 * - `assumeUtc`: las de SQLite (`datetime('now')`) vienen en UTC sin zona.
 * - Las de las transportadoras sin zona se toman como hora de Colombia (UTC-5).
 * Devuelve null si no se puede interpretar.
 */
export function toIsoDate(raw, { assumeUtc = false } = {}) {
    if (raw == null || raw === '') return null;
    if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? null : raw.toISOString();
    const text = String(raw).trim();

    // Formato de WCF que usan algunas APIs: /Date(1734900000000)/ o /Date(1734900000000-0500)/
    const wcf = text.match(/^\/Date\((-?\d+)(?:[+-]\d{4})?\)\/$/);
    if (wcf) {
        const d = new Date(Number(wcf[1]));
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }

    const local = text.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)(\.\d+)?$/);
    if (local) {
        const time = local[2].length === 5 ? `${local[2]}:00` : local[2];
        const d = new Date(`${local[1]}T${time}${assumeUtc ? 'Z' : '-05:00'}`);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
        const d = new Date(`${text}T12:00:00${assumeUtc ? 'Z' : '-05:00'}`);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    // dd/mm/aaaa [hh:mm[:ss]], común en las transportadoras colombianas.
    const dmy = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
    if (dmy) {
        const [, dd, mm, yyyy, hh = '12', mi = '00', ss = '00'] = dmy;
        const pad = (v) => String(v).padStart(2, '0');
        const d = new Date(`${yyyy}-${pad(mm)}-${pad(dd)}T${pad(hh)}:${mi}:${ss}${assumeUtc ? 'Z' : '-05:00'}`);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    // ISO con zona u otro formato que Date entienda sin ambigüedad.
    if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(text)) {
        const d = new Date(text);
        return Number.isNaN(d.getTime()) ? null : d.toISOString();
    }
    return null;
}

/**
 * Ordena eventos del más reciente al más antiguo. Usa la fecha de la
 * transportadora y, si no la hay (novedad sintética de Envia), la de registro.
 */
export function sortEventsDesc(events) {
    const stamp = (ev) => {
        const iso = toIsoDate(ev?.event_date ?? ev?.date) || toIsoDate(ev?.created_at, { assumeUtc: true });
        return iso ? Date.parse(iso) : 0;
    };
    return [...(events || [])].sort((a, b) => stamp(b) - stamp(a));
}

/** Novedad vigente en la entrega a partir del último evento, o null. */
export function deliveryIssue(lastEvent, shipmentStatus) {
    if (shipmentStatus !== 'in_transit' || !lastEvent) return null;
    const text = eventText(lastEvent);
    if (!ISSUE_RE.test(text)) return null;
    const title = eventTitle(lastEvent).replace(/^Novedad:\s*/i, '') || String(lastEvent.description || '').trim();
    return { actionable: !TEAM_ONLY_ISSUE_RE.test(text), text: title || null };
}

/**
 * Etapa que ve el cliente.
 * Sin envío: 'pending_payment' | 'preparing' | 'delivered' | 'cancelled' | 'in_transit'.
 * Con envío: 'label_created' | 'in_transit' | 'out_for_delivery' | 'at_office' |
 *            'delivered' | 'returned' | 'cancelled' | 'preparing' (guía anulada,
 *            el pedido sigue en bodega a la espera de una nueva).
 */
export function journeyStage({ shipmentStatus = null, orderStatus = null, receiptStatus = null, lastEvent = null } = {}) {
    if (receiptStatus === 'confirmed') return 'delivered';

    if (!shipmentStatus) {
        if (orderStatus === 'pending_payment') return 'pending_payment';
        if (orderStatus === 'delivered') return 'delivered';
        if (orderStatus === 'shipped') return 'in_transit';
        if (['cancelled', 'refunded', 'failed'].includes(orderStatus)) return 'cancelled';
        return 'preparing';
    }

    switch (shipmentStatus) {
        case 'created':
        case 'pickup_requested':
            return 'label_created';
        case 'in_transit': {
            const title = eventTitle(lastEvent);
            if (title && OUT_FOR_DELIVERY_RE.test(title)) return 'out_for_delivery';
            if (title && AT_OFFICE_RE.test(title)) return 'at_office';
            return 'in_transit';
        }
        case 'delivered':
            return 'delivered';
        case 'returned':
            return 'returned';
        default:
            // cancelled / error: la guía no sirve. Si el pedido sigue vivo, vuelve a bodega.
            return ['paid', 'processing'].includes(orderStatus) ? 'preparing' : 'cancelled';
    }
}

/** Índice de la etapa en JOURNEY_STEPS (0 a 4), o -1 si no va en la barra. */
export function journeyStep(stage) {
    if (stage === 'at_office') return JOURNEY_STEPS.indexOf('out_for_delivery');
    return JOURNEY_STEPS.indexOf(stage);
}

/** Etapas en las que ya no hay nada más que esperar (la página deja de consultar). */
export function isFinalStage(stage) {
    return ['delivered', 'returned', 'cancelled'].includes(stage);
}

/**
 * Quién tiene el paquete.
 * 'dobleyo'  en bodega: pedido pagado sin guía, o guía creada sin recoger.
 * 'carrier'  la transportadora lo recogió y lo lleva.
 * 'customer' entregado (según la transportadora o confirmado por el cliente).
 * 'review'   la transportadora lo da por entregado y el cliente dice que no le llegó.
 * 'returned' devuelto al remitente.
 * null       sin custodia: pedido sin pagar, cancelado o guía anulada sin pedido vivo.
 */
export function custodyOf({ shipmentStatus = null, orderStatus = null, receiptStatus = null } = {}) {
    if (receiptStatus === 'confirmed') return 'customer';
    if (!shipmentStatus || shipmentStatus === 'cancelled' || shipmentStatus === 'error') {
        if (['paid', 'processing'].includes(orderStatus)) return 'dobleyo';
        if (orderStatus === 'delivered') return 'customer';
        return null;
    }
    if (shipmentStatus === 'created' || shipmentStatus === 'pickup_requested') return 'dobleyo';
    if (shipmentStatus === 'in_transit') return 'carrier';
    if (shipmentStatus === 'delivered') return receiptStatus === 'not_received' ? 'review' : 'customer';
    if (shipmentStatus === 'returned') return 'returned';
    return null;
}

/**
 * Qué puede responder el cliente sobre la entrega.
 * - confirmar: cuando el paquete ya salió (en tránsito o entregado), porque a
 *   veces llega antes de que la transportadora actualice el estado.
 * - reportar que no llegó: solo si la transportadora lo da por entregado, aún
 *   no respondió y no han pasado RECEIPT_REPORT_WINDOW_DAYS días.
 */
export function receiptActions({ shipmentStatus = null, receiptStatus = null, orderStatus = null, deliveredAt = null, now = Date.now() } = {}) {
    if (['cancelled', 'refunded', 'failed'].includes(orderStatus)) return { canConfirm: false, canReport: false };
    const canConfirm = receiptStatus !== 'confirmed' && ['in_transit', 'delivered'].includes(shipmentStatus);
    let canReport = shipmentStatus === 'delivered' && !receiptStatus;
    if (canReport && deliveredAt) {
        const iso = toIsoDate(deliveredAt, { assumeUtc: true });
        if (iso && now - Date.parse(iso) > RECEIPT_REPORT_WINDOW_DAYS * 24 * 60 * 60 * 1000) canReport = false;
    }
    return { canConfirm, canReport };
}

// Referencias de customer_orders: DY-<ms>-<hex> en la tienda (4 hex en los
// pedidos antiguos, 10 en los nuevos; server/routes/orders.js) y
// SUBC-<ms en base 36>-<6 hex> en los cobros de suscripción (subscriptions.js).
const ORDER_REFERENCE_RE = /^(?:DY-\d{10,16}(?:-[A-F0-9]{4,16})?|SUBC-[0-9A-Z]{6,12}-[A-F0-9]{4,16})$/;

/** ¿Es una referencia de pedido (ya en mayúsculas y sin espacios)? */
export function isOrderReference(code) {
    return typeof code === 'string' && ORDER_REFERENCE_RE.test(code);
}

/**
 * Lo que escribe el cliente en el buscador: número de guía o referencia del
 * pedido (DY-... o SUBC-...). Quita espacios y pasa a mayúsculas. Devuelve
 * null si no parece ninguno de los dos.
 */
export function parseTrackingQuery(input) {
    const code = String(input ?? '').normalize('NFKC').replace(/\s+/g, '').toUpperCase();
    if (code.length < 4 || code.length > 40) return null;
    if (isOrderReference(code)) return { kind: 'reference', code };
    if (/^[A-Z0-9][A-Z0-9-]{3,39}$/.test(code)) return { kind: 'guide', code };
    return null;
}
