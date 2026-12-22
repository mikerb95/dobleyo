// API pública de "Rastrea tu envío" (GET /api/tracking/:code) y recibido del
// cliente (POST /api/tracking/receipt). Usa el servicio real con la BD simulada
// para comprobar sobre todo la privacidad: la consulta por guía nunca devuelve
// la referencia ni datos personales, y responder exige la clave o ser el dueño.
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../db.js', () => ({ query: vi.fn() }));

// Sesión simulada: la cabecera x-test-user hace las veces del JWT.
vi.mock('../../auth.js', () => ({
    optionalAuth: (req, _res, next) => {
        const id = req.headers['x-test-user'];
        req.user = id ? { id: Number(id), role: 'client' } : null;
        next();
    },
}));

vi.mock('../../services/audit.js', () => ({
    logAudit: vi.fn().mockResolvedValue(null),
    logSystemAudit: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../services/email.js', () => ({
    sendOrderDeliveredEmail: vi.fn().mockResolvedValue({ success: true }),
}));
vi.mock('../../services/alerts.js', () => ({
    notifyReceiptProblem: vi.fn(),
}));
vi.mock('../../services/interrapidisimo.js', () => ({
    trackingUrlForGuide: (guide) => `https://inter.example/rastreo/${guide}`,
}));
vi.mock('../shipping.js', () => ({
    refreshShipment: vi.fn().mockResolvedValue(undefined),
}));

import { trackingRouter } from '../tracking.js';
import { refreshShipment } from '../shipping.js';
import { notifyReceiptProblem } from '../../services/alerts.js';
import { logAudit, logSystemAudit } from '../../services/audit.js';
import { query } from '../../db.js';
import { receiptToken } from '../../utils/trackingLink.js';

const REF = 'DY-1734567890123-AB12CD34EF';
const OWNER = 42;

const baseRow = {
    order_id: 7, reference: REF, order_status: 'shipped', user_id: OWNER,
    customer_name: 'Ana Pérez', customer_email: 'ana@example.com',
    shipping_city: 'Medellín', shipping_department: 'Antioquia', currency: 'COP',
    shipment_id: 11, provider: 'interrapidisimo', status: 'in_transit', guide_number: '240041234567', mp_code: null,
    delivery_company_name: 'Interrapidísimo', tracking_url: null,
    tracking_updated_at: '2026-12-22 14:00:00', shipment_created_at: '2026-12-20 10:00:00',
    delivered_at: null, delivery_email_sent_at: null,
    receipt_status: null, receipt_at: null, receipt_source: null, receipt_note: null,
};

const events = [
    { update_state: 'En centro de distribución', description: 'Medellín', event_date: '2026-12-21 18:20', created_at: '2026-12-21 23:30:00' },
    { update_state: 'Recibido en oficina de origen', description: null, event_date: '2026-12-20 16:00', created_at: '2026-12-20 21:10:00' },
];

/** Respuestas de la BD según la consulta, no según el orden de las llamadas. */
function mockDb({ row = baseRow, claim = false, eventRows = events } = {}) {
    query.mockImplementation(async (sql) => {
        if (/LEFT JOIN shipments s ON s\.id = \(/.test(sql)) return { rows: row ? [row] : [] };
        if (/WHERE s\.guide_number = \?/.test(sql)) return { rows: row ? [row] : [] };
        if (/WHERE s\.id = \?/.test(sql) && /SELECT/.test(sql)) return { rows: row ? [row] : [] };
        if (/SET tracking_updated_at = datetime\('now'\)/.test(sql)) return { rows: claim ? [{ id: row.shipment_id }] : [] };
        if (/FROM shipment_events/.test(sql)) return { rows: eventRows };
        if (/SET receipt_status = 'confirmed'/.test(sql)) return { rows: [{ receipt_at: '2026-12-22 15:00:00' }] };
        if (/SET receipt_status = 'not_received'/.test(sql)) return { rows: [{ receipt_at: '2026-12-22 15:00:00' }] };
        return { rows: [] };
    });
}

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/tracking', trackingRouter);
    return app;
}

let app;
beforeAll(() => {
    process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
    app = buildApp();
});
beforeEach(() => mockDb());

describe('GET /api/tracking/:code', () => {
    it('por guía: estado, transportadora y movimientos, sin referencia ni datos personales', async () => {
        const res = await request(app).get('/api/tracking/2400%204123%204567');
        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body.data).toMatchObject({
            kind: 'guide',
            stage: 'in_transit',
            custody: 'carrier',
            carrier: 'Interrapidísimo',
            guideNumber: '240041234567',
            destination: 'Medellín, Antioquia',
            carrierTrackingUrl: 'https://inter.example/rastreo/240041234567',
        });
        expect(res.body.data.events.map((e) => e.title)).toEqual(['En centro de distribución', 'Recibido en oficina de origen']);
        const text = JSON.stringify(res.body);
        expect(text).not.toContain(REF);
        expect(text).not.toContain('Ana');
        expect(text).not.toContain('ana@example.com');
        expect(res.body.data).not.toHaveProperty('receipt');
        expect(res.body.data).not.toHaveProperty('canConfirm');
    });

    it('número inválido: 422 con código', async () => {
        const res = await request(app).get('/api/tracking/%3Cscript%3E');
        expect(res.status).toBe(422);
        expect(res.body).toMatchObject({ success: false, code: 'invalid' });
    });

    it('sin coincidencias: 404 con código', async () => {
        mockDb({ row: null });
        const res = await request(app).get('/api/tracking/999999999');
        expect(res.status).toBe(404);
        expect(res.body).toMatchObject({ success: false, code: 'not_found' });
    });

    it('por referencia sin clave ni sesión: solo el estado, sin acciones', async () => {
        const res = await request(app).get(`/api/tracking/${REF}`);
        expect(res.status).toBe(200);
        expect(res.body.data.kind).toBe('reference');
        expect(res.body.data).not.toHaveProperty('receipt');
        expect(res.body.data).not.toHaveProperty('reference');
    });

    it('por referencia con la clave del correo: acciones de recibido', async () => {
        const res = await request(app).get(`/api/tracking/${REF}`).set('X-Receipt-Key', receiptToken(REF));
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({
            reference: REF,
            receipt: { status: null, at: null },
            canConfirm: true,
            canReport: false,
        });
    });

    it('la clave de otro pedido no sirve', async () => {
        const res = await request(app).get(`/api/tracking/${REF}`).set('X-Receipt-Key', receiptToken('DY-1734567890124-AB12CD34EF'));
        expect(res.body.data).not.toHaveProperty('receipt');
    });

    it('con la sesión del dueño hay acciones; con la de otro usuario no', async () => {
        const owner = await request(app).get(`/api/tracking/${REF}`).set('x-test-user', String(OWNER));
        expect(owner.body.data.canConfirm).toBe(true);
        const other = await request(app).get(`/api/tracking/${REF}`).set('x-test-user', '99');
        expect(other.body.data).not.toHaveProperty('canConfirm');
    });

    it('guía de un envío anulado: etapa voided y sin custodia', async () => {
        mockDb({ row: { ...baseRow, status: 'cancelled' } });
        const res = await request(app).get('/api/tracking/240041234567');
        expect(res.body.data).toMatchObject({ stage: 'voided', step: -1, final: true, custody: null });
    });

    it('sin la clave no se revela que el cliente reportó que no le llegó', async () => {
        mockDb({ row: { ...baseRow, status: 'delivered', order_status: 'delivered', delivered_at: '2026-12-21 20:00:00', receipt_status: 'not_received' } });
        const res = await request(app).get('/api/tracking/240041234567');
        expect(res.body.data.custody).toBe('customer');
        expect(JSON.stringify(res.body)).not.toContain('not_received');
    });

    it('si el dato está viejo consulta a la transportadora una vez', async () => {
        mockDb({ claim: true });
        const res = await request(app).get('/api/tracking/240041234567');
        expect(res.status).toBe(200);
        expect(refreshShipment).toHaveBeenCalledWith(11, 'poll');
    });

    it('si otro ya reclamó el refresco, no consulta', async () => {
        mockDb({ claim: false });
        await request(app).get('/api/tracking/240041234567');
        expect(refreshShipment).not.toHaveBeenCalled();
    });
});

describe('POST /api/tracking/receipt', () => {
    it('sin clave ni sesión: 401', async () => {
        const res = await request(app).post('/api/tracking/receipt').send({ reference: REF, received: true });
        expect(res.status).toBe(401);
        expect(res.body.code).toBe('unauthorized');
    });

    it('con una clave equivocada y sin sesión: 401', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF, received: true, key: receiptToken('DY-1734567890124-AB12CD34EF') });
        expect(res.status).toBe(401);
    });

    it('referencia inválida: 422', async () => {
        const res = await request(app).post('/api/tracking/receipt').send({ reference: 'nada', received: true });
        expect(res.status).toBe(422);
    });

    it('acepta la referencia de un cobro de suscripción (SUBC-...)', async () => {
        const sub = 'SUBC-MJC4X8K0-A1B2C3';
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: sub.toLowerCase(), received: true, key: receiptToken(sub) });
        expect(res.status).not.toBe(422);
        expect(res.status).not.toBe(401);
    });

    it('una clave con caracteres no ASCII responde 401 en vez de colgar la petición', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF, received: true, key: 'é' + 'a'.repeat(31) });
        expect(res.status).toBe(401);
    });

    it('con la clave del correo confirma, marca el pedido entregado y audita como sistema', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF.toLowerCase(), received: true, key: receiptToken(REF) });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ status: 'confirmed', at: '2026-12-22T15:00:00.000Z' });

        const update = query.mock.calls.find(([sql]) => /SET receipt_status = 'confirmed'/.test(sql));
        expect(update[1]).toEqual(['email', null, 11]);
        expect(query.mock.calls.some(([sql]) => /UPDATE customer_orders SET status = 'delivered'/.test(sql))).toBe(true);
        expect(logSystemAudit).toHaveBeenCalledWith('receipt_confirmed', 'shipments', 11, expect.objectContaining({ source: 'email' }));
    });

    it('el dueño con sesión confirma desde Mi cuenta', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .set('x-test-user', String(OWNER))
            .send({ reference: REF, received: true });
        expect(res.status).toBe(200);
        const update = query.mock.calls.find(([sql]) => /SET receipt_status = 'confirmed'/.test(sql));
        expect(update[1][0]).toBe('account');
        expect(logAudit).toHaveBeenCalledWith(OWNER, 'receipt_confirmed', 'shipments', 11, expect.any(Object));
    });

    it('otro usuario con sesión no puede responder por el pedido', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .set('x-test-user', '99')
            .send({ reference: REF, received: true });
        expect(res.status).toBe(404);
        expect(query.mock.calls.some(([sql]) => /SET receipt_status/.test(sql))).toBe(false);
    });

    it('"no me ha llegado" sobre un envío entregado avisa al equipo con la nota', async () => {
        mockDb({ row: { ...baseRow, status: 'delivered', order_status: 'delivered', delivered_at: new Date().toISOString().slice(0, 19).replace('T', ' ') } });
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF, received: false, note: '  Nadie   recibió  en portería ', key: receiptToken(REF) });
        expect(res.status).toBe(200);
        expect(res.body.data.status).toBe('not_received');
        expect(notifyReceiptProblem).toHaveBeenCalledWith(expect.objectContaining({
            reference: REF,
            note: 'Nadie recibió en portería',
        }));
    });

    it('no se puede reportar un envío que sigue en camino', async () => {
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF, received: false, key: receiptToken(REF) });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('not_allowed');
        expect(notifyReceiptProblem).not.toHaveBeenCalled();
    });

    it('pedido que aún no sale de la bodega: 409 not_shipped', async () => {
        mockDb({ row: { ...baseRow, shipment_id: null, status: null } });
        const res = await request(app).post('/api/tracking/receipt')
            .send({ reference: REF, received: true, key: receiptToken(REF) });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('not_shipped');
    });
});
