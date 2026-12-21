// GET /api/account/nav-summary contra SQLite real: el resumen que personaliza
// los paneles del mega menú (último pedido, suscripción vigente, favoritos).

import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-navsum-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';

let currentUser = { id: 1, role: 'client' };
vi.mock('../../auth.js', () => ({
  authenticateToken: (req, res, next) => {
    if (!currentUser) return res.status(401).json({ success: false, error: 'No autenticado' });
    req.user = currentUser;
    next();
  },
  comparePassword: vi.fn(),
}));
vi.mock('../../services/audit.js', () => ({ logAudit: vi.fn().mockResolvedValue(null) }));

let db, app;

beforeAll(async () => {
  db = await import('../../db.js');
  await db.query(`CREATE TABLE users (id INTEGER PRIMARY KEY, first_name TEXT)`);
  await db.query(`CREATE TABLE products (
    id TEXT PRIMARY KEY, slug TEXT, name TEXT, image_url TEXT, price INTEGER, is_active INTEGER DEFAULT 1)`);
  await db.query(`CREATE TABLE customer_orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT, reference TEXT, user_id INTEGER, status TEXT, created_at TEXT, total_cop INTEGER)`);
  await db.query(`CREATE TABLE customer_order_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT, order_id INTEGER, product_name TEXT, product_image TEXT, quantity INTEGER)`);
  await db.query(`CREATE TABLE subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, reference TEXT, user_id INTEGER, product_name TEXT, frequency_days INTEGER,
    status TEXT, next_billing_date TEXT, amount_cop INTEGER, created_at TEXT)`);
  await db.query(`CREATE TABLE user_favorites (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, product_id TEXT, created_at TEXT)`);
  const { accountRouter } = await import('../account.js');
  app = express();
  app.use(express.json());
  app.use('/api/account', accountRouter);
});

beforeEach(async () => {
  currentUser = { id: 1, role: 'client' };
  for (const t of ['users', 'products', 'customer_orders', 'customer_order_items', 'subscriptions', 'user_favorites']) {
    await db.query(`DELETE FROM ${t}`);
  }
  await db.query(`INSERT INTO users (id, first_name) VALUES (1, 'Ana'), (2, 'Beto')`);
  await db.query(`INSERT INTO products (id, slug, name, image_url, price, is_active) VALUES
    ('isnos-geisha', 'isnos-geisha', 'Isnos Geisha', '/a.webp', 72000, 1),
    ('pitalito-sidra', 'pitalito-sidra', 'Pitalito Sidra', '/b.webp', 65000, 1),
    ('viejo', 'viejo', 'Producto retirado', NULL, 1000, 0)`);
});

describe('GET /api/account/nav-summary', () => {
  it('sin sesión responde 401', async () => {
    currentUser = null;
    const res = await request(app).get('/api/account/nav-summary');
    expect(res.status).toBe(401);
  });

  it('una cuenta nueva devuelve el nombre y lo demás vacío', async () => {
    const res = await request(app).get('/api/account/nav-summary');
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.body).toEqual({
      success: true,
      data: { firstName: 'Ana', lastOrder: null, subscription: null, favorites: [] },
    });
  });

  it('trae solo el último pedido, con sus unidades y el primer producto', async () => {
    await db.query(`INSERT INTO customer_orders (id, reference, user_id, status, created_at, total_cop) VALUES
      (10, 'DY-OLD', 1, 'delivered', '2026-11-01 10:00:00', 50000),
      (11, 'DY-NEW', 1, 'shipped', '2026-12-10 10:00:00', 137000),
      (12, 'DY-OTRO', 2, 'paid', '2026-12-15 10:00:00', 9000)`);
    await db.query(`INSERT INTO customer_order_items (order_id, product_name, product_image, quantity) VALUES
      (11, 'Isnos Geisha', '/a.webp', 1), (11, 'Pitalito Sidra', '/b.webp', 2), (12, 'X', NULL, 1)`);
    const { body } = await request(app).get('/api/account/nav-summary');
    expect(body.data.lastOrder).toEqual({
      reference: 'DY-NEW',
      status: 'shipped',
      createdAt: '2026-12-10 10:00:00',
      totalCop: 137000,
      itemCount: 3,
      firstItem: { name: 'Isnos Geisha', image: '/a.webp' },
    });
  });

  it('prefiere la suscripción activa y omite las canceladas', async () => {
    await db.query(`INSERT INTO subscriptions (reference, user_id, product_name, frequency_days, status, next_billing_date, amount_cop) VALUES
      ('S-CAN', 1, 'Isnos Geisha', 15, 'cancelled', '2026-12-25', 64800),
      ('S-PAU', 1, 'Pitalito Sidra', 30, 'paused', '2026-12-28', 58500),
      ('S-ACT', 1, 'Isnos Geisha', 15, 'active', '2027-01-05', 64800)`);
    const { body } = await request(app).get('/api/account/nav-summary');
    expect(body.data.subscription).toEqual({
      reference: 'S-ACT',
      productName: 'Isnos Geisha',
      frequencyDays: 15,
      status: 'active',
      nextBillingDate: '2027-01-05',
      amountCop: 64800,
    });
  });

  it('favoritos: los tres más recientes y solo productos activos', async () => {
    await db.query(`INSERT INTO user_favorites (user_id, product_id, created_at) VALUES
      (1, 'isnos-geisha', '2026-12-01'), (1, 'viejo', '2026-12-05'), (1, 'pitalito-sidra', '2026-12-03'),
      (2, 'isnos-geisha', '2026-12-09')`);
    const { body } = await request(app).get('/api/account/nav-summary');
    expect(body.data.favorites.map((f) => f.id)).toEqual(['pitalito-sidra', 'isnos-geisha']);
    expect(body.data.favorites[0]).toEqual({
      id: 'pitalito-sidra', name: 'Pitalito Sidra', slug: 'pitalito-sidra', image: '/b.webp', price: 65000,
    });
  });
});
