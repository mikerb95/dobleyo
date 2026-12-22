// Resumen del panel: solo suman las ventas pagadas de los tres canales (tienda
// web, MercadoLibre y ventas externas) y la producción sale del pipeline real.
// Las consultas corren de verdad contra un SQLite en memoria con datos de
// prueba: así se valida el SQL, no solo la forma de la respuesta.

import { describe, it, expect, vi, beforeAll } from 'vitest';
import express from 'express';
import request from 'supertest';

const mem = vi.hoisted(() => ({ client: null, calls: [] }));

vi.mock('../../db.js', () => ({
    query: async (sql, args = []) => {
        mem.calls.push({ sql, args });
        const r = await mem.client.execute({ sql, args });
        return { rows: r.rows, rowsAffected: r.rowsAffected };
    },
}));

vi.mock('../../auth.js', () => ({
    authenticateToken: (req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); },
    requireRole: () => (_req, _res, next) => next(),
}));

import { dashboardRouter } from '../dashboard.js';

const SCHEMA = [
    `CREATE TABLE customer_orders (id INTEGER PRIMARY KEY, status TEXT, total_cop INTEGER, payment_method TEXT,
        currency TEXT NOT NULL DEFAULT 'COP', shipping_city TEXT, shipping_department TEXT, created_at TIMESTAMP)`,
    `CREATE TABLE customer_order_items (id INTEGER PRIMARY KEY, order_id INTEGER, product_name TEXT,
        quantity INTEGER, subtotal_cop INTEGER)`,
    `CREATE TABLE sales_tracking (id INTEGER PRIMARY KEY, purchase_date TEXT, total_amount INTEGER,
        order_status TEXT, recipient_city TEXT, recipient_state TEXT, products TEXT)`,
    `CREATE TABLE external_sales (id INTEGER PRIMARY KEY, sale_date DATE, total INTEGER, status TEXT,
        customer_city TEXT, customer_state TEXT)`,
    `CREATE TABLE external_sale_items (id INTEGER PRIMARY KEY, sale_id INTEGER, product_id TEXT,
        quantity INTEGER, subtotal INTEGER)`,
    `CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, stock_quantity INTEGER, stock_min INTEGER,
        cost INTEGER, price INTEGER, is_active INTEGER)`,
    `CREATE TABLE storage_quants (id INTEGER PRIMARY KEY, lot_id TEXT, stock_state TEXT, qty_kg REAL)`,
    `CREATE TABLE packaged_coffee (id INTEGER PRIMARY KEY, unit_count INTEGER, created_at TIMESTAMP)`,
    `CREATE TABLE production_quality_checks (id INTEGER PRIMARY KEY, check_number TEXT, overall_score REAL,
        check_date TIMESTAMP)`,
    `CREATE TABLE coffee_harvests (id INTEGER PRIMARY KEY, lot_id TEXT, created_at TIMESTAMP)`,
    `CREATE TABLE roasted_coffee (id INTEGER PRIMARY KEY, created_at TIMESTAMP)`,
];

const ago = (d) => `datetime('now', '-${d} days')`;

const DATA = [
    // Tienda web
    `INSERT INTO customer_orders VALUES
        (1, 'paid',            100000, 'epayco', 'COP', 'Bogotá',   'Cundinamarca', ${ago(5)}),
        (2, 'processing',       50000, NULL,     'COP', 'Medellín', 'Antioquia',    ${ago(3)}),
        (3, 'processing',       40000, 'cod',    'COP', 'Cali',     'Valle',        ${ago(2)}),
        (4, 'delivered',        30000, 'cod',    'COP', 'cali ',    'Valle',        ${ago(10)}),
        (5, 'pending_payment',  70000, 'epayco', 'COP', 'Bogotá',   'Cundinamarca', ${ago(1)}),
        (6, 'cancelled',        20000, 'epayco', 'COP', 'Bogotá',   'Cundinamarca', ${ago(4)}),
        (7, 'refunded',         25000, 'epayco', 'COP', 'Bogotá',   'Cundinamarca', ${ago(6)}),
        (8, 'paid',                99, 'epayco', 'USD', 'Bogotá',   'Cundinamarca', ${ago(2)}),
        (9, 'paid',             80000, 'epayco', 'COP', 'Bogotá',   'Cundinamarca', ${ago(40)})`,
    `INSERT INTO customer_order_items VALUES
        (1, 1, 'Café Sierra 500 g', 2, 90000),
        (2, 2, 'Café Sierra 500 g', 1, 45000),
        (3, 3, 'Prensa francesa',   1, 40000),
        (4, 4, 'Café Huila 250 g',  1, 25000)`,
    // MercadoLibre (una fecha en ISO con zona horaria, como llega de la API)
    `INSERT INTO sales_tracking VALUES
        (1, ${ago(7)}, 60000, 'paid', 'Bogotá', 'Bogotá D.C.', '[{"title":"Café Sierra 500 g","quantity":1,"unit_price":60000}]'),
        (2, ${ago(12)}, 40000, 'partially_refunded', 'Medellín', 'Antioquia', '[{"title":"Molino manual","quantity":1,"unit_price":40000}]'),
        (3, ${ago(3)}, 55000, 'cancelled', 'Cali', 'Valle', '[]'),
        (4, strftime('%Y-%m-%dT%H:%M:%S.000-05:00', 'now', '-8 days'), 30000, 'paid', 'Unknown', NULL, '[]'),
        (5, ${ago(50)}, 45000, 'paid', 'Bogotá', 'Bogotá D.C.', '[]')`,
    // Ventas externas
    `INSERT INTO external_sales VALUES
        (1, date('now', '-9 days'), 35000, 'completada', 'Bogotá', 'Cundinamarca'),
        (2, date('now', '-2 days'), 20000, 'pendiente',  'Bogotá', 'Cundinamarca'),
        (3, date('now', '-4 days'), 15000, 'cancelada',  'Bogotá', 'Cundinamarca')`,
    `INSERT INTO external_sale_items VALUES (1, 1, 'P1', 1, 35000), (2, 2, 'P1', 1, 20000)`,
    `INSERT INTO products VALUES
        ('P1', 'Café Huila 250 g', 0, 2, 10000, 25000, 1),
        ('P2', 'Café Sierra 500 g', 10, 2, 5000, 45000, 1)`,
    // Producción
    `INSERT INTO storage_quants VALUES (1, 'L1', 'green', 100), (2, 'L2', 'green', 50),
        (3, 'L3', 'roasted', 20), (4, 'L4', 'green', 0)`,
    `INSERT INTO packaged_coffee VALUES (1, 10, ${ago(5)}), (2, 6, ${ago(40)})`,
    `INSERT INTO production_quality_checks VALUES
        (1, 'CUP-L1-1', 86.5, ${ago(3)}), (2, 'CUP-L2-1', 84.5, ${ago(10)}),
        (3, 'QC-0001', 90, ${ago(2)}), (4, 'CUP-L3-1', 0, ${ago(2)}), (5, 'CUP-L4-1', 88, ${ago(45)})`,
    `INSERT INTO coffee_harvests VALUES (1, 'L1', ${ago(5)}), (2, 'L2', ${ago(5)}), (3, 'L0', ${ago(40)})`,
    `INSERT INTO roasted_coffee VALUES (1, ${ago(5)})`,
];

function buildApp() {
    const app = express();
    app.use('/api/dashboard', dashboardRouter);
    return app;
}

beforeAll(async () => {
    const { createClient } = await import('@libsql/client');
    mem.client = createClient({ url: ':memory:' });
    for (const sql of [...SCHEMA, ...DATA]) await mem.client.execute(sql);
});

describe('GET /api/dashboard/summary', () => {
    it('suma solo lo pagado de los tres canales y compara con el periodo anterior', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary?range=30d');

        expect(res.status).toBe(200);
        const { sales, channel } = res.body.data;
        expect(channel).toBe('all');
        // Web 180.000 (pagado, en preparación en línea, contraentrega entregada)
        // + MercadoLibre 130.000 (paid, partially_refunded, paid) + externas 35.000.
        expect(sales.revenue).toBe(345000);
        expect(sales.orders).toBe(7);
        expect(sales.aov).toBe(Math.round(345000 / 7));
        // Periodo anterior: web 80.000 + MercadoLibre 45.000, dos pedidos.
        expect(sales.delta_revenue).toBe(176);
        expect(sales.delta_orders).toBe(250);
        expect(sales.by_channel).toEqual([
            { id: 'web', label: 'Tienda web', revenue: 180000, orders: 3, delta_revenue: 125 },
            { id: 'ml', label: 'MercadoLibre', revenue: 130000, orders: 3, delta_revenue: 188.9 },
            { id: 'external', label: 'Ventas externas', revenue: 35000, orders: 1, delta_revenue: null },
        ]);
        const timelineTotal = sales.timeline.reduce((s, p) => s + p.revenue, 0);
        expect(timelineTotal).toBe(345000);
    });

    it('agrupa los estados de los tres canales; contraentrega sin entregar no cuenta como pagada', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary');
        const byStatus = Object.fromEntries(res.body.data.by_status.map((s) => [s.status, s.count]));

        expect(byStatus).toEqual({
            paid: 6, cancelled: 3, pending: 2, cod_pending: 1, refunded: 1, partially_refunded: 1,
        });
    });

    it('une ciudades escritas distinto y descarta las desconocidas', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary');
        const cities = res.body.data.top_cities.map((c) => [c.city.trim().toLowerCase(), c.orders, c.revenue]);

        expect(cities).toEqual([
            ['bogotá', 3, 195000],
            ['medellín', 2, 90000],
            ['cali', 1, 30000],
        ]);
    });

    it('arma el ranking de productos con los ítems pagados de cada canal', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary');

        expect(res.body.data.top_products).toEqual([
            { title: 'Café Sierra 500 g', units: 4, revenue: 195000 },
            { title: 'Café Huila 250 g', units: 2, revenue: 60000 },
            { title: 'Molino manual', units: 1, revenue: 40000 },
        ]);
    });

    it('con channel=web solo mira la tienda', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary?channel=web');
        const { sales, top_products: products, channel } = res.body.data;

        expect(channel).toBe('web');
        expect(sales.revenue).toBe(180000);
        expect(sales.by_channel.map((c) => c.id)).toEqual(['web']);
        expect(products.map((p) => [p.title, p.revenue])).toEqual([
            ['Café Sierra 500 g', 135000],
            ['Café Huila 250 g', 25000],
        ]);
    });

    it('un canal o rango desconocido vuelve a todos los canales y 30 días', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary?channel=otro&range=5y');

        expect(res.body.data.channel).toBe('all');
        expect(res.body.data.range).toBe('30d');
    });

    it('toma la producción del pipeline: existencias, empaque, cataciones y series', async () => {
        const res = await request(buildApp()).get('/api/dashboard/summary');
        const { production, inventory } = res.body.data;

        expect(production.green).toEqual({ lots: 2, kg: 150 });
        expect(production.roasted).toEqual({ lots: 1, kg: 20 });
        expect(production.packaged).toEqual({ units: 10, batches: 1 });
        expect(production.sca).toEqual({ avg: 85.5, count: 2 });
        expect(production.timeline).toHaveLength(1);
        expect(production.timeline[0]).toMatchObject({ registered: 2, roasted: 1 });
        expect(inventory).toEqual({ total_products: 2, low_stock: 1, out_of_stock: 1, inventory_value: 50000 });
    });

    it('las fechas y formatos viajan como parámetros, no dentro del SQL', async () => {
        mem.calls.length = 0;
        await request(buildApp()).get('/api/dashboard/summary?range=90d');

        expect(mem.calls.length).toBeGreaterThan(0);
        for (const { sql } of mem.calls) expect(sql).not.toMatch(/-\d+ days|%Y/);
        expect(mem.calls.some(({ args }) => args.includes('-90 days'))).toBe(true);
    });
});

describe('GET /api/dashboard/kpis', () => {
    it('usa la misma definición de ventas pagadas para la app móvil', async () => {
        const res = await request(buildApp()).get('/api/dashboard/kpis');
        const kpis = Object.fromEntries(res.body.data.map((k) => [k.id, k]));

        expect(res.status).toBe(200);
        expect(kpis.sales.value).toMatch(/345\.000/);
        expect(kpis.sales.delta).toBe(176);
        expect(kpis.orders.value).toBe(7);
        expect(kpis.lowstock.value).toBe(1);
        expect(kpis.sales.spark.reduce((s, v) => s + v, 0)).toBe(345000);
    });
});
