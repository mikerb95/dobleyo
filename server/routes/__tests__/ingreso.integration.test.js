// API de ingreso de punta a punta con el MODELO SIMULADO (US$0): base real
// con todas las migraciones, foto y PDF como cuerpo binario, caché por huella,
// creación de productos y suma de stock. Se mockea solo la autenticación.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { sembrar, migrarBaseTemporal } from '../../services/asistente/__tests__/escenario.js';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-ingreso-api-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.ASISTENTE_MODELO_FALSO = '1';

const sesion = { user: { id: 1, role: 'admin' } };

vi.mock('../../auth.js', () => ({
  authenticateToken: (req, _res, next) => { req.user = sesion.user; next(); },
  requireRole: (roles) => (req, res, next) => {
    const permitidos = Array.isArray(roles) ? roles : [roles];
    if (permitidos.includes(req.user?.role)) return next();
    res.status(403).json({ error: 'Permisos insuficientes' });
  },
}));

// Sin MercadoLibre en pruebas.
vi.mock('../../services/mlStock.js', () => ({ scheduleStockSync: vi.fn() }));

let app;
let query;

// JPEG mínimo: el modelo simulado no mira los bytes, el servidor sí el tipo y la huella.
const foto = (n = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

beforeAll(async () => {
  migrarBaseTemporal(dbFile);
  ({ query } = await import('../../db.js'));
  await sembrar(query);
  await query(`INSERT INTO asistente_topes (id, empresa_usd, usuario_usd) VALUES (1, 5, 2)
               ON CONFLICT(id) DO UPDATE SET empresa_usd = 5, usuario_usd = 2`);
  await query(`INSERT INTO products (id, name, category, origin, variety, price, stock_quantity, is_active)
               VALUES ('tst-pitalito-sidra', 'Pitalito Sidra', 'cafe', 'Pitalito, Huila', 'Sidra', 52000, 4, 1)`);
  const { ingresoRouter } = await import('../ingreso.js');
  app = express();
  app.use(express.json());
  app.use('/api/ingreso', ingresoRouter);
}, 120_000);

describe('API de ingreso', () => {
  it('el estado dice que la IA está disponible (simulada)', async () => {
    const r = await request(app).get('/api/ingreso/estado');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ ia: 'disponible', simulada: true });
  });

  it('solo admin', async () => {
    sesion.user = { id: 2, role: 'caficultor' };
    const r = await request(app).get('/api/ingreso/estado');
    sesion.user = { id: 1, role: 'admin' };
    expect(r.status).toBe(403);
  });

  it('lee una foto, registra el consumo y la segunda vez sale de la caché sin costo', async () => {
    const antes = (await query('SELECT COUNT(*) n FROM asistente_consumo')).rows[0].n;
    const r1 = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(1));
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ valido: true, fuente: 'imagen', desdeCache: false });
    expect(r1.body.data.borrador).toMatchObject({ department: 'Huila', variety: 'Sidra' });
    expect(r1.body.data.costoUsd).toBeGreaterThan(0);

    const r2 = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(1));
    expect(r2.body.data).toMatchObject({ desdeCache: true, costoUsd: 0 });
    const despues = (await query('SELECT COUNT(*) n FROM asistente_consumo')).rows[0].n;
    expect(Number(despues) - Number(antes)).toBe(1);
  });

  it('lee texto y pide la redacción a partir de los campos', async () => {
    const r = await request(app).post('/api/ingreso/leer?tipo=accesorio').send({ texto: 'Prensa francesa Hario de 350 ml, vidrio.' });
    expect(r.status).toBe(200);
    expect(r.body.data.borrador.subcategory).toBe('prensa');
    const c = await request(app).post('/api/ingreso/leer?tipo=cafe').send({ campos: { variety: 'Geisha', department: 'Huila' } });
    expect(c.body.data.fuente).toBe('campos');
  });

  it('rechaza tipos, archivos y textos inválidos con mensajes claros', async () => {
    expect((await request(app).post('/api/ingreso/leer?tipo=vino').send({ texto: 'algo largo de verdad' })).status).toBe(400);
    expect((await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/gif').send(Buffer.from('GIF89a'))).status).toBe(400);
    expect((await request(app).post('/api/ingreso/leer?tipo=cafe').send({ texto: 'corto' })).status).toBe(422);
    const pdfRoto = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-roto'));
    expect(pdfRoto.status).toBe(422);
  });

  it('con el tope agotado no llama al modelo', async () => {
    await query('UPDATE asistente_topes SET empresa_usd = 0, usuario_usd = 0 WHERE id = 1');
    const r = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(9));
    await query('UPDATE asistente_topes SET empresa_usd = 5, usuario_usd = 2 WHERE id = 1');
    expect(r.status).toBe(429);
  });

  it('encuentra el producto parecido', async () => {
    const r = await request(app).post('/api/ingreso/parecidos').send({ borrador: { category: 'cafe', name: 'Sidra Honey', municipality: 'Pitalito' } });
    expect(r.body.data.map((p) => p.id)).toContain('tst-pitalito-sidra');
  });

  it('crea el producto con su ficha técnica y el movimiento de entrada', async () => {
    const r = await request(app).post('/api/ingreso/productos').send({
      category: 'cafe', name: 'Isnos Geisha Lavado', department: 'Huila', municipality: 'Isnos', variety: 'Geisha',
      altitude_min: 1750, altitude_max: 1900, sca_score: 88, notes_es: ['Jazmín'], notes_en: ['Jasmine'],
      process: 'Lavado', roast: 'Claro', price: 68000, cost: 30000, stock_quantity: 20, weight: 250,
    });
    expect(r.status).toBe(201);
    expect(r.body.data.slug).toBe('isnos-geisha-lavado');
    const p = (await query('SELECT * FROM products WHERE id = ?', [r.body.data.id])).rows[0];
    expect(p).toMatchObject({ origin: 'Isnos, Huila', variety: 'Geisha', altitude_min: 1750, sca_score: 88, stock_quantity: 20, is_active: 0 });
    const mov = (await query('SELECT quantity FROM inventory_movements WHERE product_id = ?', [p.id])).rows;
    expect(mov).toEqual([expect.objectContaining({ quantity: 20 })]);

    // El mismo nombre otra vez: id y slug distintos, sin chocar.
    const r2 = await request(app).post('/api/ingreso/productos').send({ category: 'cafe', name: 'Isnos Geisha Lavado', price: 68000 });
    expect(r2.body.data.slug).toBe('isnos-geisha-lavado-2');
  });

  it('no crea un producto con datos inválidos', async () => {
    const r = await request(app).post('/api/ingreso/productos').send({ category: 'cafe', name: '', price: 'mucho' });
    expect(r.status).toBe(422);
    expect(r.body.errores.length).toBeGreaterThanOrEqual(2);
  });

  it('suma stock a uno que ya existe', async () => {
    const r = await request(app).post('/api/ingreso/reabastecer').send({ productId: 'tst-pitalito-sidra', cantidad: 6, costo: 25000 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ antes: 4, despues: 10 });
    const p = (await query('SELECT stock_quantity, cost FROM products WHERE id = ?', ['tst-pitalito-sidra'])).rows[0];
    expect(p).toMatchObject({ stock_quantity: 10, cost: 25000 });
    expect((await request(app).post('/api/ingreso/reabastecer').send({ productId: 'no-existe', cantidad: 1 })).status).toBe(404);
    expect((await request(app).post('/api/ingreso/reabastecer').send({ productId: 'tst-pitalito-sidra', cantidad: 0 })).status).toBe(422);
  });
});
