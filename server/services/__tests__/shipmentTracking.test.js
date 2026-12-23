// Correo de pedido entregado (una sola vez, con reintento) y resumen de envío
// que usa Mi cuenta.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../db.js', () => ({ query: vi.fn() }));
vi.mock('../audit.js', () => ({
    logAudit: vi.fn().mockResolvedValue(null),
    logSystemAudit: vi.fn().mockResolvedValue(null),
}));
vi.mock('../email.js', () => ({ sendOrderDeliveredEmail: vi.fn() }));
vi.mock('../alerts.js', () => ({ notifyReceiptProblem: vi.fn() }));
vi.mock('../interrapidisimo.js', () => ({ trackingUrlForGuide: (g) => `https://inter.example/${g}` }));

import { query } from '../../db.js';
import { sendOrderDeliveredEmail } from '../email.js';
import { handleShipmentDelivered, retryDeliveredEmails, shipmentSummariesForOrders, refreshStaleShipmentsForOrders } from '../shipmentTracking.js';

const deliveredRow = {
    guide_number: '240041234567',
    delivery_company_name: 'Interrapidísimo',
    delivered_at: '2026-12-22 15:00:00',
    reference: 'DY-1734567890123-AB12CD34EF',
    customer_name: 'Ana Pérez',
    customer_email: 'ana@example.com',
    order_status: 'delivered',
};

/** BD simulada: `claimed` decide si el reclamo atómico de la marca gana. */
function mockDb({ claimed = true, row = deliveredRow, pending = [] } = {}) {
    query.mockImplementation(async (sql) => {
        if (/SET delivery_email_sent_at = datetime\('now'\)/.test(sql)) return { rows: claimed ? [{ id: 11 }] : [] };
        if (/SELECT s\.guide_number/.test(sql)) return { rows: row ? [row] : [] };
        if (/SELECT s\.id FROM shipments s/.test(sql)) return { rows: pending };
        return { rows: [] };
    });
}
const released = () => query.mock.calls.some(([sql]) => /SET delivery_email_sent_at = NULL/.test(sql));

beforeEach(() => {
    sendOrderDeliveredEmail.mockResolvedValue({ success: true });
});

describe('handleShipmentDelivered', () => {
    it('guarda la fecha de entrega sin pisar la que ya había', async () => {
        mockDb();
        await handleShipmentDelivered(11);
        const [sql, params] = query.mock.calls[0];
        expect(sql).toMatch(/delivered_at = COALESCE\(delivered_at, datetime\('now'\)\)/);
        expect(params).toEqual([11]);
    });

    it('manda el correo una vez con los datos del pedido', async () => {
        mockDb();
        const r = await handleShipmentDelivered(11);
        expect(r).toEqual({ sent: true });
        expect(sendOrderDeliveredEmail).toHaveBeenCalledWith('ana@example.com', 'Ana Pérez', {
            reference: deliveredRow.reference,
            guideNumber: '240041234567',
            deliveryCompanyName: 'Interrapidísimo',
            deliveredAt: '2026-12-22 15:00:00',
            lang: undefined,
            hasAccount: false,
        });
        expect(released()).toBe(false);
    });

    it('pasa el idioma del pedido y si el cliente tiene cuenta', async () => {
        mockDb({ row: { ...deliveredRow, lang: 'en', has_account: 1 } });
        await handleShipmentDelivered(11);
        const [, , data] = sendOrderDeliveredEmail.mock.calls.at(-1);
        expect(data).toMatchObject({ lang: 'en', hasAccount: true });
        const select = query.mock.calls.find(([sql]) => /SELECT s\.guide_number/.test(sql))[0];
        expect(select).toMatch(/o\.lang/);
        expect(select).toMatch(/AS has_account/);
    });

    it('si otro proceso ya lo reclamó (webhook y sondeo a la vez), no lo repite', async () => {
        mockDb({ claimed: false });
        const r = await handleShipmentDelivered(11);
        expect(r).toEqual({ sent: false, reason: 'already_handled' });
        expect(sendOrderDeliveredEmail).not.toHaveBeenCalled();
    });

    it('si el correo falla, libera la marca para reintentar', async () => {
        mockDb();
        sendOrderDeliveredEmail.mockResolvedValue({ success: false, error: 'rate limit' });
        const r = await handleShipmentDelivered(11);
        expect(r).toEqual({ sent: false, reason: 'send_failed' });
        expect(released()).toBe(true);
    });

    it('con el destinatario bloqueado por rebote deja la marca y no reintenta', async () => {
        mockDb();
        sendOrderDeliveredEmail.mockResolvedValue({ success: false, skipped: true, error: 'Destinatario suprimido' });
        const r = await handleShipmentDelivered(11);
        expect(r).toEqual({ sent: false, reason: 'suppressed' });
        expect(released()).toBe(false);
    });

    it('sin correo del cliente o con el pedido anulado no envía y deja la marca', async () => {
        mockDb({ row: { ...deliveredRow, customer_email: null } });
        expect(await handleShipmentDelivered(11)).toEqual({ sent: false, reason: 'no_recipient' });
        mockDb({ row: { ...deliveredRow, order_status: 'refunded' } });
        expect(await handleShipmentDelivered(11)).toEqual({ sent: false, reason: 'no_recipient' });
        expect(sendOrderDeliveredEmail).not.toHaveBeenCalled();
        expect(released()).toBe(false);
    });
});

describe('retryDeliveredEmails', () => {
    it('reintenta los pendientes y cuenta los que salieron', async () => {
        mockDb({ pending: [{ id: 11 }, { id: 12 }] });
        sendOrderDeliveredEmail
            .mockResolvedValueOnce({ success: true })
            .mockResolvedValueOnce({ success: false, error: 'caído' });
        expect(await retryDeliveredEmails(5)).toBe(1);
        expect(sendOrderDeliveredEmail).toHaveBeenCalledTimes(2);
    });
});

describe('shipmentSummariesForOrders', () => {
    it('resume el envío vigente de cada pedido con su último movimiento', async () => {
        query.mockImplementation(async (sql) => {
            if (/FROM shipments WHERE order_id IN/.test(sql)) {
                return {
                    rows: [
                        { id: 21, order_id: 1, provider: 'envia', status: 'in_transit', guide_number: 'G-1', delivery_company_name: 'Coordinadora', tracking_url: 'https://carrier.example/G-1', delivered_at: null, receipt_status: null, receipt_at: null },
                        { id: 20, order_id: 1, provider: 'envia', status: 'cancelled', guide_number: 'G-0', delivery_company_name: 'Coordinadora', tracking_url: null, delivered_at: null, receipt_status: null, receipt_at: null },
                    ],
                };
            }
            if (/FROM shipment_events/.test(sql)) {
                return { rows: [{ shipment_id: 21, update_state: 'En reparto', description: null, event_date: '2026-12-22 08:15', created_at: '2026-12-22 13:20:00' }] };
            }
            return { rows: [] };
        });
        const map = await shipmentSummariesForOrders([{ id: 1, status: 'shipped' }, { id: 2, status: 'paid' }]);
        expect(map.has(2)).toBe(false);
        expect(map.get(1)).toMatchObject({
            stage: 'out_for_delivery',
            custody: 'carrier',
            carrier: 'Coordinadora',
            guideNumber: 'G-1',
            carrierTrackingUrl: 'https://carrier.example/G-1',
            lastEvent: { title: 'En reparto', date: '2026-12-22T13:15:00.000Z' },
            canConfirm: true,
            canReport: false,
        });
    });
});

describe('refreshStaleShipmentsForOrders (Mi cuenta)', () => {
    const stale = { shipment_id: 31, status: 'in_transit', mp_code: null, provider: 'envia', guide_number: '9001' };

    function mockRefreshDb({ candidates = [stale], claimed = true } = {}) {
        query.mockImplementation(async (sql) => {
            if (/SELECT id AS shipment_id/.test(sql)) return { rows: candidates };
            if (/SET tracking_updated_at = datetime\('now'\)/.test(sql)) return { rows: claimed ? [{ id: 31 }] : [] };
            return { rows: [] };
        });
    }

    beforeEach(() => { query.mockReset(); });

    it('consulta a la transportadora los envíos en curso con el dato viejo', async () => {
        mockRefreshDb();
        const refresh = vi.fn().mockResolvedValue({ status: 'in_transit' });
        expect(await refreshStaleShipmentsForOrders([5, 6], refresh)).toBe(1);
        expect(refresh).toHaveBeenCalledWith(31, 'poll');
        const [sql, params] = query.mock.calls[0];
        expect(sql).toMatch(/order_id IN \(\?, \?\)/);
        expect(sql).toMatch(/LIMIT 3/);
        expect(params).toEqual([5, 6, 'created', 'pickup_requested', 'in_transit', '-10 minutes']);
    });

    it('no repite la consulta si otra visita ya la reclamó', async () => {
        mockRefreshDb({ claimed: false });
        const refresh = vi.fn();
        expect(await refreshStaleShipmentsForOrders([5], refresh)).toBe(0);
        expect(refresh).not.toHaveBeenCalled();
    });

    it('sin pedidos no consulta nada', async () => {
        const refresh = vi.fn();
        expect(await refreshStaleShipmentsForOrders([], refresh)).toBe(0);
        expect(query).not.toHaveBeenCalled();
    });

    it('si la transportadora falla, Mi cuenta sale igual', async () => {
        mockRefreshDb();
        const refresh = vi.fn().mockRejectedValue(new Error('Envia caído'));
        expect(await refreshStaleShipmentsForOrders([5], refresh)).toBe(0);
    });
});
