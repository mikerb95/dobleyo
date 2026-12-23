// Material Management (/api/materials) contra un SQLite real.
//
// Verifica que las existencias y "en proceso" salgan de los libros reales, que
// el historial junte los tres libros con el mismo tipo de movimiento y que una
// baja descuente en el libro correcto sin borrar nada. Se mockean solo
// autenticación, rate limiting y la sincronización con MercadoLibre.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-materials-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';

const session = { user: { id: 1, role: 'admin' } };

vi.mock('../../auth.js', () => ({
    authenticateToken: (req, _res, next) => { req.user = session.user; next(); },
    requireRole: (roles) => (req, res, next) => {
        const allowed = Array.isArray(roles) ? roles : [roles];
        if (allowed.includes(req.user?.role)) return next();
        res.status(403).json({ error: 'Permisos insuficientes' });
    },
}));

vi.mock('../../middleware/rateLimit.js', () => ({
    apiLimiter: (_req, _res, next) => next(),
    globalLimiter: (_req, _res, next) => next(),
}));

const mlSync = vi.hoisted(() => ({ scheduleStockSync: vi.fn() }));
vi.mock('../../services/mlStock.js', () => mlSync);

vi.mock('../../services/ntfy.js', () => ({
    sendNtfyAsync: vi.fn(),
    sendNtfy: vi.fn().mockResolvedValue({ ok: true }),
}));

let query, app, storage, supplyId;

const LOT = 'COL-HUI-1800-CAT-HUM-A1B2';

beforeAll(async () => {
    ({ query } = await import('../../db.js'));

    await query(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY, first_name TEXT, last_name TEXT, name TEXT, email TEXT, role TEXT)`);
    await query(`INSERT OR IGNORE INTO users (id, first_name, last_name, email, role)
                 VALUES (1, 'Ana', 'Bodega', 'ana@dobleyo.cafe', 'admin')`);
    await query(`CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT,
        entity_type TEXT, entity_id TEXT, details TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
    await query(`CREATE TABLE IF NOT EXISTS client_operations (
        client_op_id TEXT PRIMARY KEY, user_id INTEGER, endpoint TEXT, status TEXT DEFAULT 'pending',
        response_status INTEGER, response_body TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);

    const { createFinanceTables } = await import('../../migrations/create_finance_tables.js');
    await createFinanceTables();
    const { createCoffeeTables } = await import('../../migrations/create_coffee_tables.js');
    await createCoffeeTables();
    await query(`CREATE TABLE IF NOT EXISTS farms (
        id INTEGER PRIMARY KEY AUTOINCREMENT, slug TEXT UNIQUE, name TEXT, caficultor_id INTEGER,
        region TEXT, altitude_min INTEGER, is_published INTEGER DEFAULT 0, created_at TIMESTAMP)`);
    const { createStorageLocations } = await import('../../migrations/create_storage_locations.js');
    await createStorageLocations();
    const { createCostTracking } = await import('../../migrations/create_cost_tracking.js');
    await createCostTracking();

    await query(`CREATE TABLE IF NOT EXISTS products (
        id VARCHAR(50) PRIMARY KEY, sku TEXT, name TEXT, category TEXT, is_active INTEGER,
        stock_quantity INTEGER NOT NULL DEFAULT 0, stock_min INTEGER DEFAULT 0, price INTEGER,
        created_at TIMESTAMP, updated_at TIMESTAMP)`);
    await query(`CREATE TABLE IF NOT EXISTS product_variants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT, size_label TEXT, grind_label TEXT,
        price_cop INTEGER, stock_quantity INTEGER NOT NULL DEFAULT 0, is_active INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0)`);
    await query(`CREATE TABLE IF NOT EXISTS inventory_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT, variant_id INTEGER, movement_type TEXT,
        quantity INTEGER, quantity_before INTEGER, quantity_after INTEGER,
        reason TEXT, reference TEXT, notes TEXT, user_id INTEGER,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

    await query(`INSERT INTO products (id, sku, name, category, is_active, stock_quantity, stock_min, price) VALUES
        ('prensa', 'ACC-PRENSA', 'Prensa francesa', 'accesorio', 1, 10, 12, 90000),
        ('cafe-narino', 'CAF-NAR', 'Café Nariño', 'cafe', 1, 0, 0, 45000),
        ('chemex-oculto', 'ACC-CHX', 'Chemex', 'accesorio', 0, 2, 0, 250000)`);
    await query(`INSERT INTO product_variants (product_id, size_label, grind_label, price_cop, stock_quantity) VALUES
        ('cafe-narino', '250g', 'Grano Entero', 45000, 6),
        ('cafe-narino', '500g', 'Molido', 80000, 4)`);
    // La migración siembra insumos: se apagan para que las cuentas sean fijas.
    await query('UPDATE packaging_supplies SET is_active = 0');
    const sup = await query(`INSERT INTO packaging_supplies (sku, name, type, size_label, unit_cost_cop, stock_units, stock_min, is_active)
                 VALUES ('TEST-BOL-250', 'Bolsa kraft con válvula', 'bolsa', '250g', 900, 50, 0, 1) RETURNING id`);
    supplyId = sup.rows[0].id;

    await query(`INSERT INTO farms (slug, name) VALUES ('finca-la-sierra', 'La Sierra')`);
    await query(`INSERT INTO coffee_harvests (lot_id, farm, variety, climate, process, aroma, taste_notes)
                 VALUES (?, 'finca-la-sierra', 'CAT', 'TEMP', 'HUM', '-', '-')`, [LOT]);

    storage = await import('../../services/storageService.js');
    const { withTransaction } = await import('../../db.js');

    // Llega la cosecha, se reparte en dos estantes y una parte va a la maquila.
    await storage.postMovement({
        type: 'receipt', to: 'GREEN-A-01', lotId: LOT, stockState: 'green', qtyKg: 100,
        reasonCode: 'harvest_intake', movementUid: 'seed-in',
    });
    await storage.transferStock({
        fromCode: 'GREEN-A-01', toCode: 'GREEN-B-01', lotId: LOT, stockState: 'green', qtyKg: 30,
        movementUid: 'seed-tr', user: session.user,
    });
    await withTransaction(async (tx) => {
        const r = await tx.query(
            `INSERT INTO roasting_batches (lot_id, quantity_sent_kg, status, created_at)
             VALUES (?, 20, 'in_roasting', datetime('now', '-12 days')) RETURNING id`, [LOT]);
        await storage.issueFromLotFIFO(tx, {
            lotId: LOT, stockState: 'green', qtyKg: 20, sourceTable: 'roasting_batches',
            sourceId: r.rows[0].id, reasonCode: 'sent_to_roasting', uidPrefix: 'seed-roast',
        });
    });
    const done = await query(
        `INSERT INTO roasting_batches (lot_id, quantity_sent_kg, status) VALUES (?, 10, 'completed') RETURNING id`, [LOT]);
    await query(
        `INSERT INTO roasted_coffee (roasting_id, roast_level, weight_kg, weight_loss_percent, status)
         VALUES (?, 'medium', 8.4, 16, 'ready_for_storage')`, [done.rows[0].id]);

    const { materialsRouter } = await import('../materials.js');
    app = express();
    app.use(express.json());
    app.use('/api/materials', materialsRouter);
});

async function quant(code, state = 'green') {
    const { rows } = await query(
        `SELECT COALESCE(SUM(q.qty_kg), 0) AS kg FROM storage_quants q
           JOIN storage_locations l ON l.id = q.location_id
          WHERE q.lot_id = ? AND q.stock_state = ? AND l.code = ?`, [LOT, state, code]);
    return Number(rows[0].kg);
}

describe('Existencias', () => {
    it('café a granel: lee los quants por ubicación con la finca del lote', async () => {
        const res = await request(app).get('/api/materials/stock/bulk').expect(200);
        const rows = res.body.data.map((r) => [r.location.code, r.qty_kg]);
        expect(rows).toEqual([['GREEN-A-01', 50], ['GREEN-B-01', 30]]);
        expect(res.body.totals.green).toBe(80);
        expect(res.body.lots).toBe(1);
        expect(res.body.data[0].coffee).toEqual({ farm: 'La Sierra', variety: 'Caturra', process: 'Lavado' });

        const filtered = await request(app).get('/api/materials/stock/bulk?q=b-01').expect(200);
        expect(filtered.body.data).toHaveLength(1);
        expect(filtered.body.totals.all).toBe(30);
    });

    it('en proceso: lo que está en la tostadora y lo recibido sin ubicar', async () => {
        const res = await request(app).get('/api/materials/stock/in-process').expect(200);
        const { at_roaster, received_unplaced, totals } = res.body.data;
        expect(at_roaster).toHaveLength(1);
        expect(at_roaster[0]).toMatchObject({ lot_id: LOT, qty_kg: 20, from_codes: 'GREEN-A-01', late: true });
        expect(at_roaster[0].days).toBeGreaterThanOrEqual(12);
        expect(received_unplaced).toHaveLength(1);
        expect(received_unplaced[0]).toMatchObject({ lot_id: LOT, qty_kg: 8.4, roast_level: 'Medio' });
        expect(totals).toEqual({ at_roaster_kg: 20, received_unplaced_kg: 8.4 });
    });

    it('productos: la existencia de un producto con presentaciones es la suma de ellas', async () => {
        const res = await request(app).get('/api/materials/stock/products').expect(200);
        const byId = Object.fromEntries(res.body.data.map((p) => [p.id, p]));
        expect(byId['cafe-narino'].units).toBe(10);
        expect(byId['cafe-narino'].variants.map((v) => [v.label, v.units]))
            .toEqual([['250g · Grano Entero', 6], ['500g · Molido', 4]]);
        expect(byId.prensa).toMatchObject({ units: 10, stock_min: 12, below_min: true });
        expect(byId['chemex-oculto'].is_active).toBe(false);

        const hidden = await request(app).get('/api/materials/stock/products?show=hidden').expect(200);
        expect(hidden.body.data.map((p) => p.id)).toEqual(['chemex-oculto']);
        const low = await request(app).get('/api/materials/stock/products?show=low').expect(200);
        expect(low.body.data.map((p) => p.id)).toEqual(['prensa']);
        await request(app).get('/api/materials/stock/products?show=raro').expect(400);
    });

    it('resumen: solo sumas de los libros', async () => {
        const res = await request(app).get('/api/materials/overview').expect(200);
        expect(res.body.data.bulk.green).toEqual({ kg: 80, lots: 1 });
        expect(res.body.data.in_process).toEqual({
            at_roaster_kg: 20, at_roaster_batches: 1, received_unplaced_kg: 8.4, received_unplaced_count: 1,
        });
        expect(res.body.data.products).toEqual({ with_stock: 3, units: 22 });
        expect(res.body.data.supplies).toEqual({ units: 50, attention: 0 });
    });
});

describe('Pérdidas y averías', () => {
    it('café a granel: asienta una salida con el motivo y descuenta solo esa ubicación', async () => {
        const res = await request(app).post('/api/materials/write-offs').send({
            material: 'bulk', locationCode: 'GREEN-B-01', lotId: LOT, stockState: 'green',
            quantity: 5.5, reason: 'damage', notes: 'Saco roto en el traslado',
        }).expect(201);
        expect(res.body.data).toMatchObject({ material: 'bulk', qty: 5.5, unit: 'kg', reason: 'Daño o avería' });
        expect(await quant('GREEN-B-01')).toBe(24.5);
        expect(await quant('GREEN-A-01')).toBe(50);

        const { rows } = await query(
            'SELECT movement_type, reason_code, notes FROM storage_movements WHERE id = ?', [res.body.data.movement_id]);
        expect(rows[0]).toEqual({ movement_type: 'issue', reason_code: 'writeoff:damage', notes: 'Saco roto en el traslado' });
    });

    it('café a granel: no deja dar de baja más de lo que hay', async () => {
        const res = await request(app).post('/api/materials/write-offs').send({
            material: 'bulk', locationCode: 'GREEN-B-01', lotId: LOT, stockState: 'green', quantity: 99, reason: 'missing',
        }).expect(409);
        expect(res.body.error).toMatch(/Existencia insuficiente en GREEN-B-01/);
        expect(await quant('GREEN-B-01')).toBe(24.5);
    });

    it('el motivo "Otro" exige una nota y la lista de motivos es cerrada', async () => {
        const other = await request(app).post('/api/materials/write-offs').send({
            material: 'supply', supplyId, quantity: 1, reason: 'other',
        }).expect(422);
        expect(other.body.error).toMatch(/describa qué pasó/);
        await request(app).post('/api/materials/write-offs').send({
            material: 'supply', supplyId, quantity: 1, reason: 'robo',
        }).expect(422);
        await request(app).post('/api/materials/write-offs').send({
            material: 'product', productId: 'prensa', quantity: 1.5, reason: 'damage',
        }).expect(422);
    });

    it('producto sin presentaciones: merma con referencia BAJA y aviso a MercadoLibre', async () => {
        mlSync.scheduleStockSync.mockClear();
        const res = await request(app).post('/api/materials/write-offs').send({
            material: 'product', productId: 'prensa', quantity: 3, reason: 'expired',
        }).expect(201);
        expect(res.body.data).toMatchObject({ before: 10, after: 7, unit: 'u' });
        expect(mlSync.scheduleStockSync).toHaveBeenCalledWith(['prensa']);
        const { rows } = await query(
            `SELECT movement_type, quantity, reason, reference, user_id FROM inventory_movements WHERE id = ?`,
            [res.body.data.movement_id]);
        expect(rows[0]).toEqual({ movement_type: 'merma', quantity: 3, reason: 'Vencido', reference: 'BAJA:expired', user_id: 1 });
    });

    it('producto con presentaciones: pide la presentación y descuenta solo esa', async () => {
        const sinPresentacion = await request(app).post('/api/materials/write-offs').send({
            material: 'product', productId: 'cafe-narino', quantity: 1, reason: 'damage',
        }).expect(409);
        expect(sinPresentacion.body.error).toMatch(/se vende por presentaciones/);

        const { rows: [v] } = await query(`SELECT id FROM product_variants WHERE size_label = '500g'`);
        const res = await request(app).post('/api/materials/write-offs').send({
            material: 'product', productId: 'cafe-narino', variantId: v.id, quantity: 4, reason: 'contamination',
        }).expect(201);
        expect(res.body.data).toMatchObject({ before: 4, after: 0, detail: '500g · Molido' });
        const { rows } = await query('SELECT stock_quantity FROM product_variants ORDER BY id');
        expect(rows.map((r) => r.stock_quantity)).toEqual([6, 0]);
    });

    it('insumo de empaque: salida marcada como baja', async () => {
        const res = await request(app).post('/api/materials/write-offs').send({
            material: 'supply', supplyId, quantity: 5, reason: 'other', notes: 'Bolsas húmedas',
        }).expect(201);
        expect(res.body.data).toMatchObject({ before: 50, after: 45 });
        const { rows } = await query('SELECT reason, source_table FROM packaging_supply_movements WHERE id = ?',
            [res.body.data.movement_id]);
        expect(rows[0]).toEqual({ reason: 'Otro: Bolsas húmedas', source_table: 'material_writeoff' });
    });
});

describe('Movimientos', () => {
    it('junta los tres libros con un tipo común y pagina en el servidor', async () => {
        const bajas = await request(app).get('/api/materials/movements?kind=baja').expect(200);
        expect(bajas.body.total).toBe(4);
        expect(bajas.body.data.map((m) => m.material).sort()).toEqual(['bulk', 'product', 'product', 'supply']);
        const bulk = bajas.body.data.find((m) => m.material === 'bulk');
        expect(bulk).toMatchObject({ qty: -5.5, unit: 'kg', from_code: 'GREEN-B-01', reason_code: 'writeoff:damage', user_name: 'Ana Bodega' });

        const traslados = await request(app).get('/api/materials/movements?kind=traslado').expect(200);
        expect(traslados.body.data).toHaveLength(1);
        expect(traslados.body.data[0]).toMatchObject({ from_code: 'GREEN-A-01', to_code: 'GREEN-B-01', qty: 30 });

        const page = await request(app).get('/api/materials/movements?material=bulk&limit=2&offset=0').expect(200);
        expect(page.body.data).toHaveLength(2);
        expect(page.body.total).toBe(4); // entrada, traslado, envío a tostión y la baja

        const search = await request(app).get('/api/materials/movements?q=chemex').expect(200);
        expect(search.body.total).toBe(0);
        const prod = await request(app).get('/api/materials/movements?material=product&q=Nariño').expect(200);
        expect(prod.body.data[0].detail).toBe('500g · Molido');
    });

    it('filtra por días de Colombia', async () => {
        const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());
        const res = await request(app).get(`/api/materials/movements?kind=baja&from=${hoy}&to=${hoy}`).expect(200);
        expect(res.body.total).toBe(4);
        const viejo = await request(app).get('/api/materials/movements?to=2020-01-01').expect(200);
        expect(viejo.body.total).toBe(0);
        await request(app).get('/api/materials/movements?from=ayer').expect(400);
    });
});

describe('Permisos', () => {
    it('solo admin', async () => {
        session.user = { id: 2, role: 'caficultor' };
        await request(app).get('/api/materials/overview').expect(403);
        session.user = { id: 1, role: 'admin' };
    });
});
