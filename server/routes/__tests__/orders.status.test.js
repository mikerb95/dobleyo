// Tests del cambio manual de estado de pedidos (PATCH /api/orders/:ref/status).
// "Reembolsado" exige la referencia del reembolso hecho en la pasarela y "Pagado"
// a mano exige un motivo; los dos quedan en la auditoría, nunca en `notes`.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../db.js', () => {
    const query = vi.fn();
    const withTransaction = vi.fn((fn) => fn({ query }));
    return { query, withTransaction };
});

vi.mock('../../auth.js', () => ({
    authenticateToken: (req, _res, next) => { req.user = { id: 7, role: 'admin' }; next(); },
    optionalAuth: (req, _res, next) => { req.user = null; next(); },
    requireRole: () => (_req, _res, next) => next(),
}));

vi.mock('../../services/audit.js', () => ({
    logAudit: vi.fn().mockResolvedValue(null),
    logSystemAudit: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../services/email.js', () => ({
    sendOrderConfirmationEmail: vi.fn().mockResolvedValue({ success: true }),
    sendOrderStatusEmail: vi.fn().mockResolvedValue({ success: true }),
    sendSubscriptionChargeFailedEmail: vi.fn().mockResolvedValue({ success: true }),
    sendSubscriptionCancelledEmail: vi.fn().mockResolvedValue({ success: true }),
}));

vi.mock('../../services/geocoding.js', () => ({
    geocodeOrderAsync: vi.fn().mockResolvedValue(null),
}));

vi.mock('../../services/mlStock.js', () => ({
    scheduleStockSync: vi.fn(),
}));

vi.mock('../../services/orderPayments.js', () => ({
    deductStockForOrder: vi.fn().mockResolvedValue(true),
    replenishStockForOrder: vi.fn().mockResolvedValue(true),
    notifyConfirmedSale: vi.fn().mockResolvedValue(undefined),
    sendConfirmationEmailForOrder: vi.fn(),
    applyPaymentTransaction: vi.fn(),
    reconcileOrderPayment: vi.fn(),
}));

vi.mock('../../utils/background.js', () => ({
    runInBackground: vi.fn((promise) => Promise.resolve(promise).catch(() => {})),
}));

import { ordersRouter } from '../orders.js';
import { query } from '../../db.js';
import { logAudit } from '../../services/audit.js';
import { sendOrderStatusEmail } from '../../services/email.js';
import { replenishStockForOrder } from '../../services/orderPayments.js';
import { runInBackground } from '../../utils/background.js';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/orders', ordersRouter);
    return app;
}

const ORDER = {
    id: 42,
    status: 'delivered',
    customer_email: 'cliente@test.com',
    customer_name: 'Cliente de prueba',
    total_cop: 85000,
};

// Lectura previa del pedido + UPDATE ... RETURNING
function mockStatusChange(previousStatus, nextStatus) {
    query
        .mockResolvedValueOnce({ rows: [{ ...ORDER, status: previousStatus }] })
        .mockResolvedValueOnce({ rows: [{ id: ORDER.id, reference: 'DY-TEST', status: nextStatus }] });
}

describe('PATCH /api/orders/:ref/status', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        vi.clearAllMocks();
    });

    it('rechaza Reembolsado sin referencia y no toca el pedido', async () => {
        query.mockResolvedValueOnce({ rows: [{ ...ORDER }] });

        const res = await request(app).patch('/api/orders/DY-TEST/status').send({ status: 'refunded' });

        expect(res.status).toBe(422);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toMatch(/referencia del reembolso/i);
        expect(query).toHaveBeenCalledTimes(1);
        expect(replenishStockForOrder).not.toHaveBeenCalled();
        expect(sendOrderStatusEmail).not.toHaveBeenCalled();
    });

    it('con referencia repone el stock, la audita y envía el correo en segundo plano', async () => {
        mockStatusChange('delivered', 'refunded');

        const res = await request(app)
            .patch('/api/orders/DY-TEST/status')
            .send({ status: 'refunded', refundReference: '  EP-123456 ' });

        expect(res.status).toBe(200);
        expect(replenishStockForOrder).toHaveBeenCalledWith(42, 'DY-TEST', expect.any(String));
        expect(logAudit).toHaveBeenCalledWith(7, 'update', 'customer_orders', 42, expect.objectContaining({
            status: 'refunded',
            previousStatus: 'delivered',
            refundReference: 'EP-123456',
        }));
        expect(runInBackground).toHaveBeenCalledTimes(1);
        expect(sendOrderStatusEmail).toHaveBeenCalledWith(
            'cliente@test.com',
            'Cliente de prueba',
            expect.objectContaining({ reference: 'DY-TEST', status: 'refunded' }),
        );
    });

    it('no guarda la referencia en notes, que es la nota del cliente', async () => {
        mockStatusChange('delivered', 'refunded');

        await request(app)
            .patch('/api/orders/DY-TEST/status')
            .send({ status: 'refunded', refundReference: 'EP-1' });

        const [sql, params] = query.mock.calls[1];
        expect(sql).toMatch(/UPDATE customer_orders/);
        expect(params).toEqual(['refunded', null, 'DY-TEST']);
    });

    it('rechaza Pagado a mano sin motivo', async () => {
        query.mockResolvedValueOnce({ rows: [{ ...ORDER, status: 'pending_payment' }] });

        const res = await request(app).patch('/api/orders/DY-TEST/status').send({ status: 'paid' });

        expect(res.status).toBe(422);
        expect(res.body.error).toMatch(/motivo/i);
        expect(query).toHaveBeenCalledTimes(1);
    });

    it('acepta Pagado con motivo y lo deja en la auditoría', async () => {
        mockStatusChange('pending_payment', 'paid');

        const res = await request(app)
            .patch('/api/orders/DY-TEST/status')
            .send({ status: 'paid', reason: 'Transferencia confirmada en el banco' });

        expect(res.status).toBe(200);
        expect(logAudit).toHaveBeenCalledWith(7, 'update', 'customer_orders', 42, expect.objectContaining({
            status: 'paid',
            reason: 'Transferencia confirmada en el banco',
        }));
    });

    it('guardar de nuevo el mismo estado no exige referencia ni reenvía el correo', async () => {
        mockStatusChange('refunded', 'refunded');

        const res = await request(app).patch('/api/orders/DY-TEST/status').send({ status: 'refunded' });

        expect(res.status).toBe(200);
        expect(sendOrderStatusEmail).not.toHaveBeenCalled();
    });

    it('rechaza una referencia de más de 120 caracteres', async () => {
        const res = await request(app)
            .patch('/api/orders/DY-TEST/status')
            .send({ status: 'refunded', refundReference: 'x'.repeat(121) });

        expect(res.status).toBe(422);
        expect(query).not.toHaveBeenCalled();
    });

    it('Entregado con guía vigente: no manda el correo de estado (lo manda el seguimiento)', async () => {
        mockStatusChange('shipped', 'delivered');
        query.mockResolvedValueOnce({ rows: [{ 1: 1 }] }); // envío vigente

        const res = await request(app).patch('/api/orders/DY-TEST/status').send({ status: 'delivered' });

        expect(res.status).toBe(200);
        expect(query.mock.calls[2][0]).toMatch(/FROM shipments WHERE order_id = \?/);
        expect(sendOrderStatusEmail).not.toHaveBeenCalled();
    });

    it('Entregado sin guía: manda el correo de estado', async () => {
        mockStatusChange('shipped', 'delivered');
        query.mockResolvedValueOnce({ rows: [] }); // sin envío

        const res = await request(app).patch('/api/orders/DY-TEST/status').send({ status: 'delivered' });

        expect(res.status).toBe(200);
        expect(sendOrderStatusEmail).toHaveBeenCalledWith(
            'cliente@test.com',
            'Cliente de prueba',
            expect.objectContaining({ reference: 'DY-TEST', status: 'delivered' }),
        );
    });
});
