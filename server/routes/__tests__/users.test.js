// Tests de server/routes/users.js: validación del rol, clave temporal con
// generador criptográfico y auditoría del borrado.

import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

vi.mock('../../db.js', () => ({ query: vi.fn() }));

vi.mock('../../auth.js', () => ({
    authenticateToken: (req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); },
    requireRole: () => (_req, _res, next) => next(),
    hashPassword: vi.fn().mockResolvedValue('hash-de-prueba'),
}));

vi.mock('../../services/audit.js', () => ({
    logAudit: vi.fn().mockResolvedValue(null),
}));

import { usersRouter } from '../users.js';
import { query } from '../../db.js';
import { logAudit } from '../../services/audit.js';

function buildApp() {
    const app = express();
    app.use(express.json());
    app.use('/api/users', usersRouter);
    return app;
}

describe('usersRouter', () => {
    let app;

    beforeEach(() => {
        app = buildApp();
        vi.clearAllMocks();
    });

    it('POST rechaza un rol inválido antes de tocar la base', async () => {
        const res = await request(app)
            .post('/api/users')
            .send({ email: 'nuevo@test.com', name: 'Nuevo', role: 'superadmin' });

        expect(res.status).toBe(422);
        expect(res.body.error).toBe('Rol inválido');
        expect(query).not.toHaveBeenCalled();
    });

    it('POST genera la clave temporal con crypto (16 caracteres base64url)', async () => {
        query
            .mockResolvedValueOnce({ rows: [] })                       // email libre
            .mockResolvedValueOnce({ rows: [], lastInsertRowid: 9 })   // INSERT
            .mockResolvedValueOnce({ rows: [{ id: 9, email: 'nuevo@test.com', role: 'client' }] });

        const res = await request(app)
            .post('/api/users')
            .send({ email: 'nuevo@test.com', name: 'Nuevo', role: 'client' });

        expect(res.status).toBe(201);
        expect(res.body.tempPassword).toMatch(/^[A-Za-z0-9_-]{16}$/);
    });

    it('PUT rechaza un rol inválido sin actualizar', async () => {
        const res = await request(app).put('/api/users/5').send({ role: 'root' });

        expect(res.status).toBe(422);
        expect(query).not.toHaveBeenCalled();
    });

    it('PUT sin rol sigue funcionando', async () => {
        query
            .mockResolvedValueOnce({ rows: [{ id: 5 }] })      // existe
            .mockResolvedValueOnce({ rowsAffected: 1 })        // UPDATE
            .mockResolvedValueOnce({ rows: [{ id: 5, city: 'Pasto' }] });

        const res = await request(app).put('/api/users/5').send({ city: 'Pasto' });

        expect(res.status).toBe(200);
        expect(res.body.user.city).toBe('Pasto');
    });

    it('DELETE deja el borrado en la auditoría', async () => {
        query
            .mockResolvedValueOnce({ rows: [{ email: 'borrar@test.com' }] })
            .mockResolvedValueOnce({ rowsAffected: 1 });

        const res = await request(app).delete('/api/users/5');

        expect(res.status).toBe(200);
        expect(logAudit).toHaveBeenCalledWith(1, 'delete_user', 'user', 5, { email: 'borrar@test.com' });
    });

    it('DELETE no permite borrar la propia cuenta', async () => {
        const res = await request(app).delete('/api/users/1');

        expect(res.status).toBe(400);
        expect(res.body.error).toBe('No puede eliminar su propio usuario');
        expect(query).not.toHaveBeenCalled();
    });
});
