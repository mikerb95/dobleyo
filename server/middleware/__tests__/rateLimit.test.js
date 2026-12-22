// Límites de peticiones (server/middleware/rateLimit.js). Hasta el 2026-12-22
// ninguno contaba nada: se pasaba ipKeyGenerator directo como keyGenerator y
// express-rate-limit 8 lo llamaba con la petición, no con la IP (DEBT-028).
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-rate-limit-0123456789abcdef';

const { loginLimiter, apiLimiter, globalLimiter, isAdminSession } = await import('../rateLimit.js');

const LOCAL_KEYS = ['127.0.0.1', '::1', '::ffff:127.0.0.1'];
const reset = (limiter) => Promise.all(LOCAL_KEYS.map((k) => limiter.resetKey(k)));
const adminToken = () => jwt.sign({ id: 1, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '15m' });
const clientToken = () => jwt.sign({ id: 2, role: 'client' }, process.env.JWT_SECRET, { expiresIn: '15m' });

function appWith(limiter, status = 200) {
    const app = express();
    app.use(cookieParser());
    app.use('/api', limiter);
    app.all('/api/*', (req, res) => res.sendStatus(Number(req.query.status) || status));
    return app;
}

async function hit(app, times, { path = '/api/x', auth } = {}) {
    const codes = [];
    for (let i = 0; i < times; i++) {
        const req = request(app).get(path);
        if (auth) req.set('Authorization', `Bearer ${auth}`);
        codes.push((await req).status);
    }
    return codes;
}

describe('loginLimiter', () => {
    beforeEach(() => reset(loginLimiter));

    it('bloquea al sexto intento fallido', async () => {
        const codes = await hit(appWith(loginLimiter, 401), 6);
        expect(codes.slice(0, 5).every((c) => c === 401)).toBe(true);
        expect(codes[5]).toBe(429);
    });

    it('los ingresos correctos no gastan cupo', async () => {
        const codes = await hit(appWith(loginLimiter, 200), 12);
        expect(codes.every((c) => c === 200)).toBe(true);
    });
});

describe('apiLimiter (compartido por los routers del panel)', () => {
    beforeEach(() => reset(apiLimiter));

    it('frena al anónimo después de 100 peticiones', async () => {
        const codes = await hit(appWith(apiLimiter), 101);
        expect(codes[99]).toBe(200);
        expect(codes[100]).toBe(429);
    });

    it('no cuenta las peticiones con sesión de admin', async () => {
        const app = appWith(apiLimiter);
        const codes = await hit(app, 110, { auth: adminToken() });
        expect(codes.every((c) => c === 200)).toBe(true);
    });
});

describe('globalLimiter', () => {
    beforeEach(() => reset(globalLimiter));

    it('no cuenta los webhooks ni las sesiones de admin, y sí al anónimo', async () => {
        const app = appWith(globalLimiter);
        expect((await hit(app, 610, { path: '/api/shipping/envia/webhook' })).every((c) => c === 200)).toBe(true);
        expect((await hit(app, 610, { auth: adminToken() })).every((c) => c === 200)).toBe(true);
        const anon = await hit(app, 601);
        expect(anon[599]).toBe(200);
        expect(anon[600]).toBe(429);
    }, 30_000);
});

describe('isAdminSession', () => {
    const req = (token, where = 'header') => (where === 'cookie'
        ? { cookies: { auth_token: token }, headers: {} }
        : { cookies: {}, headers: { authorization: `Bearer ${token}` } });

    it('reconoce la sesión de admin por cabecera o cookie', () => {
        expect(isAdminSession(req(adminToken()))).toBe(true);
        expect(isAdminSession(req(adminToken(), 'cookie'))).toBe(true);
    });

    it('no la reconoce para clientes, tokens de otro tipo, firmas falsas ni sin token', () => {
        expect(isAdminSession(req(clientToken()))).toBe(false);
        expect(isAdminSession(req(jwt.sign({ id: 1, role: 'admin', type: 'verification' }, process.env.JWT_SECRET)))).toBe(false);
        expect(isAdminSession(req(jwt.sign({ id: 1, role: 'admin' }, 'otra-clave')))).toBe(false);
        expect(isAdminSession({ cookies: {}, headers: {} })).toBe(false);
    });
});

describe('ningún limitador pasa ipKeyGenerator directo', () => {
    it('server/ y api/ no tienen "keyGenerator: ipKeyGenerator"', () => {
        const root = join(dirname(fileURLToPath(import.meta.url)), '../../..');
        const offenders = [];
        const walk = (dir) => {
            for (const name of readdirSync(dir)) {
                if (name === 'node_modules' || name === '__tests__') continue;
                const full = join(dir, name);
                if (statSync(full).isDirectory()) walk(full);
                else if (name.endsWith('.js') && /keyGenerator:\s*ipKeyGenerator\b/.test(readFileSync(full, 'utf8'))) offenders.push(full);
            }
        };
        walk(join(root, 'server'));
        walk(join(root, 'api'));
        expect(offenders).toEqual([]);
    });
});
