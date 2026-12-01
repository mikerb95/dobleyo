// Inventario inicial (POST /api/coffee/opening-stock) contra un SQLite real.
//
// Verifica que el lote nazca en la etapa en que está hoy el café, que solo la
// existencia actual entre al ledger de bodega y que "Qué sigue" le ofrezca el
// paso correcto. Se mockean solo autenticación, rate limiting y ntfy.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-opening-')), 'test.db');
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

// Las bolsas que se suman a un producto se propagan a MercadoLibre: aquí solo
// se verifica que se pida la sincronización.
const mlSync = vi.hoisted(() => ({ scheduleStockSync: vi.fn() }));
vi.mock('../../services/mlStock.js', () => mlSync);

vi.mock('../../services/ntfy.js', () => ({
    sendNtfyAsync: vi.fn(),
    sendNtfy: vi.fn().mockResolvedValue({ ok: true }),
}));

let query, app;

beforeAll(async () => {
    ({ query } = await import('../../db.js'));

    await query(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY, first_name TEXT, last_name TEXT, email TEXT, role TEXT)`);
    await query(`INSERT OR IGNORE INTO users (id, first_name, last_name, email, role)
                 VALUES (1, 'Admin', 'DobleYo', 'admin@dobleyo.cafe', 'admin')`);
    await query(`CREATE TABLE IF NOT EXISTS audit_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT,
        entity_type TEXT, entity_id TEXT, details TEXT,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);

    // create_cost_tracking siembra cuentas contables: necesita sus tablas.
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
        id VARCHAR(50) PRIMARY KEY, name TEXT, category TEXT, origin TEXT, process TEXT,
        roast TEXT, price INTEGER, cost INTEGER, is_active INTEGER, stock_quantity INTEGER,
        stock_min INTEGER, weight REAL, weight_unit TEXT, created_at TIMESTAMP, updated_at TIMESTAMP)`);
    await query(`CREATE TABLE IF NOT EXISTS product_variants (
        id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT, size_label TEXT, grind_label TEXT,
        price_cop INTEGER, stock_quantity INTEGER NOT NULL DEFAULT 0, is_active INTEGER DEFAULT 1,
        sort_order INTEGER DEFAULT 0)`);
    await query(`INSERT INTO products (id, name, category, is_active, stock_quantity, price)
                 VALUES ('cafe-huila', 'Café Huila', 'cafe', 1, 10, 42000),
                        ('cafe-narino', 'Café Nariño', 'cafe', 1, 0, 45000)`);
    await query(`INSERT INTO product_variants (product_id, size_label, grind_label, price_cop, stock_quantity)
                 VALUES ('cafe-narino', '250g', 'Grano Entero', 45000, 3),
                        ('cafe-narino', '500g', 'Grano Entero', 80000, 0)`);
    await query(`CREATE TABLE IF NOT EXISTS inventory_movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT, product_id TEXT, movement_type TEXT,
        quantity INTEGER, quantity_before INTEGER, quantity_after INTEGER,
        reason TEXT, reference TEXT, variant_id INTEGER, user_id INTEGER, created_at TIMESTAMP)`);

    const { coffeeRouter } = await import('../coffee.js');
    app = express();
    app.use(express.json());
    app.use('/api/coffee', coffeeRouter);
});

async function pickLocation(state) {
    const { rows } = await query(
        `SELECT l.code FROM storage_locations l
         JOIN storage_zones z ON z.id = l.zone_id
        WHERE z.zone_type = ? AND l.is_active = 1 ORDER BY l.sort_order LIMIT 1`,
        [state]
    );
    return rows[0].code;
}

async function quant(lotId, state) {
    const { rows } = await query(
        'SELECT COALESCE(SUM(qty_kg), 0) AS kg FROM storage_quants WHERE lot_id = ? AND stock_state = ?',
        [lotId, state]
    );
    return Number(rows[0].kg);
}

async function tasksOf(lotId) {
    const res = await request(app).get('/api/coffee/workflow/queue').expect(200);
    return res.body.data.tasks.filter((t) => t.lotId === lotId).map((t) => t.kind);
}

const base = { farm: 'finca-la-sierra', variety: 'CAT', process: 'HUM', climate: 'TEMP' };

describe('POST /api/coffee/opening-stock', () => {
    it('café verde: entra al estante y queda listo para la maquila', async () => {
        const location = await pickLocation('green');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({ ...base, stage: 'green', kg: 120, location, storageDate: '2026-10-05' })
            .expect(201);

        const { lotId } = res.body;
        expect(lotId).toMatch(/^COL-HUI-1800-CAT-HUM-[0-9A-F]{4}$/);
        expect(await quant(lotId, 'green')).toBe(120);
        expect(await tasksOf(lotId)).toEqual(['send_roasting']);

        const { rows } = await query('SELECT reason_code FROM storage_movements WHERE lot_id = ?', [lotId]);
        expect(rows.map((r) => r.reason_code)).toEqual(['opening_balance']);
    });

    it('café tostado: solo el tostado entra al ledger y se ofrece empacar', async () => {
        const location = await pickLocation('roasted');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({
                ...base, stage: 'roasted', kg: 16.8, greenKg: 20, roastLevel: 'MEDIUM',
                roastDate: '2026-11-20', location, container: 'BAG-5KG', containerCount: 4,
            })
            .expect(201);

        const { lotId } = res.body;
        expect(await quant(lotId, 'green')).toBe(0);
        expect(await quant(lotId, 'roasted')).toBe(16.8);
        expect(await tasksOf(lotId)).toContain('pack');

        const { rows } = await query(
            `SELECT rc.weight_loss_percent FROM roasted_coffee rc
             JOIN roasting_batches rb ON rb.id = rc.roasting_id WHERE rb.lot_id = ?`, [lotId]);
        expect(rows[0].weight_loss_percent).toBe(16);
    });

    it('café tostado sin el verde de origen: asume la merma habitual', async () => {
        const location = await pickLocation('roasted');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({
                ...base, stage: 'roasted', kg: 8.4, roastLevel: 'DARK',
                location, container: 'BAG-1KG', containerCount: 9,
            })
            .expect(201);

        const { rows } = await query('SELECT quantity_sent_kg FROM roasting_batches WHERE lot_id = ?', [res.body.lotId]);
        expect(rows[0].quantity_sent_kg).toBe(10);
    });

    it('café empacado: crea el producto de la tienda con sus bolsas', async () => {
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({
                ...base, stage: 'packaged', roastLevel: 'MEDIUM', presentation: 'MOLIDO',
                grindSize: 'MEDIUM', packageSize: '250g', unitCount: 40, acidity: 4,
            })
            .expect(201);

        const productId = res.body.packaged.productId;
        const { rows } = await query('SELECT stock_quantity FROM products WHERE id = ?', [productId]);
        expect(rows[0].stock_quantity).toBe(40);
        expect(await quant(res.body.lotId, 'roasted')).toBe(0);
        expect(await tasksOf(res.body.lotId)).toContain('label');
    });

    it('si el estante no da, no deja un lote a medias', async () => {
        const location = await pickLocation('green');
        const before = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({ ...base, stage: 'green', kg: 99999, location })
            .expect(409);

        expect(res.body.error).toMatch(/Capacidad excedida/);
        const after = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it('rechaza molido sin molienda antes de escribir nada', async () => {
        const before = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        await request(app)
            .post('/api/coffee/opening-stock')
            .send({ ...base, stage: 'packaged', roastLevel: 'MEDIUM', presentation: 'MOLIDO', packageSize: '250g', unitCount: 5 })
            .expect(400);
        const after = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        expect(after.rows[0].n).toBe(before.rows[0].n);
    });

    it('bolsas de un producto de la tienda: suman a su stock sin crear otro', async () => {
        const before = await query('SELECT COUNT(*) AS n FROM products');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({
                ...base, stage: 'packaged', roastLevel: 'MEDIUM', presentation: 'GRANO',
                packageSize: '500g', unitCount: 12, productId: 'cafe-huila', prelabeled: true,
            })
            .expect(201);

        const { rows } = await query("SELECT stock_quantity FROM products WHERE id = 'cafe-huila'");
        expect(rows[0].stock_quantity).toBe(22);
        const after = await query('SELECT COUNT(*) AS n FROM products');
        expect(after.rows[0].n).toBe(before.rows[0].n);

        const mv = await query("SELECT movement_type, quantity, reference FROM inventory_movements WHERE product_id = 'cafe-huila'");
        expect(mv.rows.at(-1)).toMatchObject({ movement_type: 'entrada', quantity: 12, reference: res.body.lotId });
        expect(mlSync.scheduleStockSync).toHaveBeenCalledWith(['cafe-huila']);

        // Ya traían etiqueta: no queda la tarea de etiquetar.
        expect(await tasksOf(res.body.lotId)).not.toContain('label');
    });

    it('producto con presentaciones: exige elegirla y suma a esa variante', async () => {
        const payload = {
            ...base, stage: 'packaged', roastLevel: 'MEDIUM', presentation: 'GRANO',
            packageSize: '250g', unitCount: 5, productId: 'cafe-narino',
        };
        const before = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        await request(app).post('/api/coffee/opening-stock').send(payload).expect(400);
        const mid = await query('SELECT COUNT(*) AS n FROM coffee_harvests');
        expect(mid.rows[0].n).toBe(before.rows[0].n);

        const { rows: [variant] } = await query(
            "SELECT id FROM product_variants WHERE product_id = 'cafe-narino' AND size_label = '250g'");
        await request(app).post('/api/coffee/opening-stock').send({ ...payload, variantId: variant.id }).expect(201);

        const { rows } = await query('SELECT stock_quantity FROM product_variants WHERE id = ?', [variant.id]);
        expect(rows[0].stock_quantity).toBe(8);
    });

    it('lista los productos de café con sus presentaciones', async () => {
        const res = await request(app).get('/api/coffee/opening-stock/products').expect(200);
        const narino = res.body.data.find((p) => p.id === 'cafe-narino');
        expect(narino.variants.map((v) => v.size)).toEqual(['250g', '500g']);
    });

    it('el valor del inventario queda en el costeo, sin asiento contable', async () => {
        const location = await pickLocation('green');
        const res = await request(app)
            .post('/api/coffee/opening-stock')
            .send({ ...base, stage: 'green', kg: 50, location, valueCop: 1_250_000 })
            .expect(201);

        const { rows } = await query('SELECT * FROM lot_costs WHERE lot_id = ?', [res.body.lotId]);
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ stage: 'harvest', cost_type: 'other', amount_cop: 1_250_000, accounting_entry_id: null });
    });

    it('una finca escrita a mano queda en el maestro para la próxima vez', async () => {
        const location = await pickLocation('green');
        const payload = {
            ...base, farm: 'finca-el-mirador', farmName: 'El Mirador', region: 'TOL', altitude: 1650,
            stage: 'green', kg: 30, location,
        };
        const res = await request(app).post('/api/coffee/opening-stock').send(payload).expect(201);
        expect(res.body.lotId).toMatch(/^COL-TOL-1650-/);

        const { rows } = await query("SELECT name, region, altitude_min, caficultor_id, is_published FROM farms WHERE slug = 'finca-el-mirador'");
        expect(rows).toEqual([{ name: 'El Mirador', region: 'TOL', altitude_min: 1650, caficultor_id: 1, is_published: 0 }]);

        // Un segundo lote de la misma finca no la duplica.
        await request(app).post('/api/coffee/opening-stock').send(payload).expect(201);
        const again = await query("SELECT COUNT(*) AS n FROM farms WHERE slug = 'finca-el-mirador'");
        expect(again.rows[0].n).toBe(1);
    });

    it('la llegada de cosecha también guarda la finca nueva', async () => {
        await request(app)
            .post('/api/coffee/harvest')
            .send({ farm: 'finca-la-palma', farmName: 'La Palma', region: 'ANT', altitude: 1900,
                    variety: 'CAS', process: 'HUM', climate: 'TEMP' })
            .expect(201);
        const { rows } = await query("SELECT name, region FROM farms WHERE slug = 'finca-la-palma'");
        expect(rows).toEqual([{ name: 'La Palma', region: 'ANT' }]);
    });

    it('el caficultor no puede cargar inventario inicial', async () => {
        session.user = { id: 2, role: 'caficultor' };
        try {
            await request(app)
                .post('/api/coffee/opening-stock')
                .send({ ...base, stage: 'green', kg: 10, location: 'GREEN-A-01' })
                .expect(403);
        } finally {
            session.user = { id: 1, role: 'admin' };
        }
    });
});
