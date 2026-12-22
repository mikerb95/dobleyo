// La venta simulada del pronóstico escribe en sales_tracking, la tabla de las
// ventas reales de MercadoLibre: en producción debe quedar bloqueada.

import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../db.js', () => ({ query: vi.fn() }));

vi.mock('../../auth.js', () => ({
    authenticateToken: (req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); },
    requireRole: () => (_req, _res, next) => next(),
}));

vi.mock('../../services/audit.js', () => ({
    logAudit: vi.fn().mockResolvedValue(null),
}));

import { forecastRouter } from '../forecast.js';
import { query } from '../../db.js';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/ml', forecastRouter);
    return app;
}

describe('POST /api/ml/forecast/demo-sale', () => {
    const originalEnv = process.env.NODE_ENV;

    afterEach(() => {
        process.env.NODE_ENV = originalEnv;
        vi.clearAllMocks();
    });

    it('en producción responde 403 y no escribe ninguna venta', async () => {
        process.env.NODE_ENV = 'production';

        const res = await request(buildApp()).post('/api/ml/forecast/demo-sale');

        expect(res.status).toBe(403);
        expect(res.body.success).toBe(false);
        expect(query).not.toHaveBeenCalled();
    });

    it('fuera de producción sigue disponible para las demostraciones', async () => {
        process.env.NODE_ENV = 'development';
        query.mockResolvedValue({ rows: [], rowsAffected: 1 });

        const res = await request(buildApp()).post('/api/ml/forecast/demo-sale');

        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(query).toHaveBeenCalledWith(expect.stringMatching(/INSERT OR IGNORE INTO sales_tracking/), expect.any(Array));
    });
});
