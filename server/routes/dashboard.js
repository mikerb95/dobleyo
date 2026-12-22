import { Router } from 'express';
import { logger } from '../logger.js';
import { query } from '../db.js';
import { authenticateToken, requireRole } from '../auth.js';

export const dashboardRouter = Router();

dashboardRouter.use(authenticateToken, requireRole('admin'));

const ok = (res, data) => res.json({ success: true, data });
const fail = (res, e, tag) => {
  logger.error(tag, e);
  res.status(500).json({ success: false, error: { code: 'db_error', message: 'Error interno del servidor' } });
};

const num = (v) => (v == null ? 0 : Number(v));
const pct = (cur, prev) => {
  if (prev == null || prev === 0) return null;
  return Number((((cur - prev) / prev) * 100).toFixed(1));
};

// Rangos soportados por el resumen ejecutivo. El modificador de fecha y el
// formato del periodo viajan como parámetros de la consulta, no interpolados.
const RANGES = {
  '30d': { days: 30,  pattern: '%Y-%m-%d', points: 30 },
  '90d': { days: 90,  pattern: '%Y-W%W',   points: 13 },
  '12m': { days: 365, pattern: '%Y-%m',    points: 12 },
};
const ago = (days) => `-${days} days`;

// ──────────────────────────────────────────────────────────────────────────
// Ventas pagadas por canal
//
// Definición aprobada por el dueño (2026-12-21): solo cuentan las ventas
// pagadas. Pendientes de pago, canceladas y reembolsadas no suman.
// - Tienda web (customer_orders): pagadas, en preparación, enviadas o
//   entregadas. Contraentrega nace en 'processing' sin cobrar: cuenta al
//   entregarse o si se marcó pagada a mano. Solo pedidos en COP: los montos se
//   guardan en la moneda del pedido aunque la columna diga _cop.
// - MercadoLibre (sales_tracking): paid y partially_refunded.
// - Ventas externas (external_sales): completada.
//
// `bucket` agrupa los estados de los tres canales para el panel "Estado de los
// pedidos". Todo lo que se interpola aquí es constante del código; las fechas
// van como parámetros.
// ──────────────────────────────────────────────────────────────────────────
export const CHANNELS = {
  web: {
    label: 'Tienda web',
    table: 'customer_orders',
    ts: 'datetime(created_at)',
    amount: 'total_cop',
    scope: "IFNULL(currency, 'COP') = 'COP'",
    paid: "(status IN ('paid', 'delivered') OR (status IN ('processing', 'shipped') AND IFNULL(payment_method, '') <> 'cod'))",
    city: 'shipping_city',
    state: 'shipping_department',
    bucket: `CASE
               WHEN status IN ('paid', 'delivered') THEN 'paid'
               WHEN status IN ('processing', 'shipped') AND IFNULL(payment_method, '') = 'cod' THEN 'cod_pending'
               WHEN status IN ('processing', 'shipped') THEN 'paid'
               WHEN status = 'pending_payment' THEN 'pending'
               WHEN status = 'cancelled' THEN 'cancelled'
               WHEN status = 'refunded' THEN 'refunded'
               ELSE 'other' END`,
  },
  ml: {
    label: 'MercadoLibre',
    table: 'sales_tracking',
    ts: 'datetime(purchase_date)',
    amount: 'total_amount',
    scope: '1 = 1',
    paid: "order_status IN ('paid', 'partially_refunded')",
    city: "NULLIF(recipient_city, 'Unknown')",
    state: 'recipient_state',
    bucket: `CASE
               WHEN order_status = 'paid' THEN 'paid'
               WHEN order_status = 'partially_refunded' THEN 'partially_refunded'
               WHEN order_status IN ('cancelled', 'invalid', 'pending_cancel') THEN 'cancelled'
               WHEN order_status IN ('payment_required', 'payment_in_process', 'partially_paid', 'confirmed') THEN 'pending'
               ELSE 'other' END`,
  },
  external: {
    label: 'Ventas externas',
    table: 'external_sales',
    ts: 'datetime(sale_date)',
    amount: 'total',
    scope: '1 = 1',
    paid: "status = 'completada'",
    city: 'customer_city',
    state: 'customer_state',
    bucket: `CASE status
               WHEN 'completada' THEN 'paid'
               WHEN 'pendiente' THEN 'pending'
               WHEN 'cancelada' THEN 'cancelled'
               ELSE 'other' END`,
  },
};
const CHANNEL_IDS = Object.keys(CHANNELS);

/** Canales del filtro: 'all' (o vacío) son los tres. */
function channelsFor(param) {
  return CHANNELS[param] ? [param] : CHANNEL_IDS;
}

/**
 * Pedidos de los canales pedidos desde `datetime('now', ?)`, con una columna
 * `paid` (1 si cuenta como ingreso). Lleva un parámetro por canal.
 */
function ordersCte(ids) {
  return ids.map((id) => {
    const c = CHANNELS[id];
    return `SELECT '${id}' AS channel, ${c.ts} AS ts, ${c.amount} AS amount,
                   CASE WHEN ${c.paid} THEN 1 ELSE 0 END AS paid,
                   ${c.bucket} AS bucket, ${c.city} AS city, ${c.state} AS state
              FROM ${c.table}
             WHERE ${c.scope} AND ${c.ts} >= datetime('now', ?)`;
  }).join('\n            UNION ALL\n');
}

/** Totales pagados del periodo actual y del anterior, por canal. */
async function paidTotals(ids, days) {
  const cur = ago(days);
  const result = await query(
    `WITH o AS (${ordersCte(ids)})
     SELECT channel,
            SUM(CASE WHEN ts >= datetime('now', ?) THEN 1 ELSE 0 END)      AS orders,
            SUM(CASE WHEN ts >= datetime('now', ?) THEN amount ELSE 0 END) AS revenue,
            SUM(CASE WHEN ts <  datetime('now', ?) THEN 1 ELSE 0 END)      AS prev_orders,
            SUM(CASE WHEN ts <  datetime('now', ?) THEN amount ELSE 0 END) AS prev_revenue
       FROM o
      WHERE paid = 1
   GROUP BY channel`,
    [...ids.map(() => ago(days * 2)), cur, cur, cur, cur]
  );
  const byId = new Map(result.rows.map((r) => [r.channel, r]));
  return ids.map((id) => {
    const r = byId.get(id) ?? {};
    return {
      id,
      label: CHANNELS[id].label,
      orders: num(r.orders),
      revenue: num(r.revenue),
      prev_orders: num(r.prev_orders),
      prev_revenue: num(r.prev_revenue),
    };
  });
}

/** Ingresos y pedidos pagados por periodo (strftime con el formato dado). */
async function paidTimeline(ids, days, pattern) {
  const result = await query(
    `WITH o AS (${ordersCte(ids)})
     SELECT strftime(?, ts) AS period, COUNT(*) AS orders, IFNULL(SUM(amount), 0) AS revenue
       FROM o
      WHERE paid = 1
   GROUP BY period
   ORDER BY period`,
    [...ids.map(() => ago(days)), pattern]
  );
  return result.rows.map((r) => ({ period: r.period, revenue: num(r.revenue), orders: num(r.orders) }));
}

/** Productos vendidos (pagados) en el periodo, sumando los canales pedidos. */
async function topProducts(ids, days) {
  const since = ago(days);
  const jobs = [];
  if (ids.includes('web')) {
    const c = CHANNELS.web;
    jobs.push(query(
      `SELECT i.product_name AS title, SUM(i.quantity) AS units, SUM(i.subtotal_cop) AS revenue
         FROM customer_order_items i
        WHERE i.order_id IN (SELECT id FROM customer_orders
                              WHERE ${c.paid} AND ${c.scope} AND ${c.ts} >= datetime('now', ?))
     GROUP BY i.product_name`, [since]).then((r) => r.rows));
  }
  if (ids.includes('external')) {
    const c = CHANNELS.external;
    jobs.push(query(
      `SELECT COALESCE(p.name, i.product_id) AS title, SUM(i.quantity) AS units, SUM(i.subtotal) AS revenue
         FROM external_sale_items i
    LEFT JOIN products p ON p.id = i.product_id
        WHERE i.sale_id IN (SELECT id FROM external_sales
                             WHERE ${c.paid} AND ${c.ts} >= datetime('now', ?))
     GROUP BY COALESCE(p.name, i.product_id)`, [since]).then((r) => r.rows));
  }
  if (ids.includes('ml')) {
    const c = CHANNELS.ml;
    // MercadoLibre guarda los ítems como JSON en cada venta.
    jobs.push(query(
      `SELECT products FROM sales_tracking WHERE ${c.paid} AND ${c.ts} >= datetime('now', ?)`, [since]
    ).then((r) => {
      const rows = [];
      for (const row of r.rows) {
        try {
          for (const p of (JSON.parse(row.products) || [])) {
            const qty = Number(p.quantity) || 1;
            rows.push({ title: p.title, units: qty, revenue: (Number(p.unit_price) || 0) * qty });
          }
        } catch { /* venta con products malformado */ }
      }
      return rows;
    }));
  }

  const map = new Map();
  for (const rows of await Promise.all(jobs)) {
    for (const r of rows) {
      const title = String(r.title || 'Producto desconocido').slice(0, 70);
      const item = map.get(title) ?? { title, units: 0, revenue: 0 };
      item.units += num(r.units);
      item.revenue += num(r.revenue);
      map.set(title, item);
    }
  }
  return [...map.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 6);
}

// Las consultas de producción no tumban el resumen si una tabla falta en algún
// entorno: devuelven filas vacías y queda en el log.
const rowsOrEmpty = (promise, tag) =>
  promise.then((r) => r.rows).catch((e) => {
    logger.error(`[dashboard] ${tag}`, e);
    return [];
  });

/**
 * Producción desde el pipeline real: existencias por estado (storage_quants,
 * las mismas de "Qué sigue" y Ubicaciones), empaque del periodo, cataciones
 * (CUP-…) y cosechas y tostiones por periodo.
 */
async function productionSummary(days, pattern) {
  const since = ago(days);
  const [stockR, packR, scaR, harvestR, roastR] = await Promise.all([
    rowsOrEmpty(query(
      `SELECT stock_state, COUNT(DISTINCT lot_id) AS lots, IFNULL(SUM(qty_kg), 0) AS kg
         FROM storage_quants
        WHERE qty_kg > 0 AND stock_state IN ('green', 'roasted')
     GROUP BY stock_state`), 'existencias'),
    rowsOrEmpty(query(
      `SELECT IFNULL(SUM(unit_count), 0) AS units, COUNT(*) AS batches
         FROM packaged_coffee
        WHERE datetime(created_at) >= datetime('now', ?)`, [since]), 'empaque'),
    rowsOrEmpty(query(
      `SELECT AVG(overall_score) AS avg_score, COUNT(*) AS n
         FROM production_quality_checks
        WHERE check_number LIKE 'CUP-%' AND overall_score > 0
          AND datetime(check_date) >= datetime('now', ?)`, [since]), 'cataciones'),
    rowsOrEmpty(query(
      `SELECT strftime(?, created_at) AS period, COUNT(*) AS n
         FROM coffee_harvests
        WHERE datetime(created_at) >= datetime('now', ?)
     GROUP BY period`, [pattern, since]), 'cosechas'),
    rowsOrEmpty(query(
      `SELECT strftime(?, created_at) AS period, COUNT(*) AS n
         FROM roasted_coffee
        WHERE datetime(created_at) >= datetime('now', ?)
     GROUP BY period`, [pattern, since]), 'tostiones'),
  ]);

  const stock = { green: { lots: 0, kg: 0 }, roasted: { lots: 0, kg: 0 } };
  for (const r of stockR) {
    if (stock[r.stock_state]) stock[r.stock_state] = { lots: num(r.lots), kg: Number(num(r.kg).toFixed(1)) };
  }

  // Serie por periodo: cosechas registradas vs. café recibido del tostador.
  const periods = {};
  for (const r of harvestR) (periods[r.period] ??= { period: r.period, registered: 0, roasted: 0 }).registered = num(r.n);
  for (const r of roastR)   (periods[r.period] ??= { period: r.period, registered: 0, roasted: 0 }).roasted = num(r.n);

  const sca = scaR[0] ?? {};
  return {
    green: stock.green,
    roasted: stock.roasted,
    packaged: { units: num(packR[0]?.units), batches: num(packR[0]?.batches) },
    sca: { avg: num(sca.n) ? Number(num(sca.avg_score).toFixed(1)) : null, count: num(sca.n) },
    timeline: Object.values(periods).sort((a, b) => a.period.localeCompare(b.period)),
  };
}

// ──────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/kpis — KPIs con tendencia (delta vs período anterior) y
// sparkline (últimos 14 días). Ventas pagadas de los tres canales. Lo usa la
// app móvil.
// ──────────────────────────────────────────────────────────────────────────
dashboardRouter.get('/kpis', async (req, res) => {
  try {
    const [totalsRes, sparkRes, lowStockRes] = await Promise.allSettled([
      paidTotals(CHANNEL_IDS, 30),
      paidTimeline(CHANNEL_IDS, 14, '%Y-%m-%d'),
      query(`SELECT COUNT(*) AS low
               FROM products
              WHERE stock_min IS NOT NULL AND stock_min > 0
                AND stock_quantity <= stock_min`),
    ]);
    if (totalsRes.status === 'rejected') throw totalsRes.reason;

    const sum = (key) => totalsRes.value.reduce((s, c) => s + c[key], 0);
    const curRev = sum('revenue'), prevRev = sum('prev_revenue');
    const curOrd = sum('orders'),  prevOrd = sum('prev_orders');
    const curAov = curOrd ? curRev / curOrd : 0;
    const prevAov = prevOrd ? prevRev / prevOrd : 0;
    const spark = sparkRes.status === 'fulfilled' ? sparkRes.value.map((p) => p.revenue) : [];
    const lowStock = lowStockRes.status === 'fulfilled' ? num(lowStockRes.value.rows[0].low) : null;

    const fmtCOP = (n) =>
      new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n);

    ok(res, [
      { id: 'sales',    label: 'Ingresos 30 días', value: fmtCOP(curRev), delta: pct(curRev, prevRev), spark },
      { id: 'orders',   label: 'Pedidos 30 días',  value: curOrd,         delta: pct(curOrd, prevOrd), spark: null },
      { id: 'aov',      label: 'Ticket promedio',  value: fmtCOP(curAov), delta: pct(curAov, prevAov), spark: null },
      { id: 'lowstock', label: 'Stock bajo',       value: lowStock ?? 0,  delta: null, spark: null },
    ]);
  } catch (e) {
    fail(res, e, '[GET /api/dashboard/kpis]');
  }
});

// ──────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/summary?range=30d|90d|12m&channel=all|web|ml|external
// Resumen ejecutivo: ventas pagadas por canal (tendencia, productos, ciudades,
// estados), producción del pipeline e inventario.
// ──────────────────────────────────────────────────────────────────────────
dashboardRouter.get('/summary', async (req, res) => {
  const range = RANGES[req.query.range] ? req.query.range : '30d';
  const channel = CHANNELS[req.query.channel] ? req.query.channel : 'all';
  const ids = channelsFor(channel);
  const { days, pattern } = RANGES[range];
  const since = ago(days);
  const cte = ordersCte(ids);
  const cteArgs = ids.map(() => since);

  try {
    const [totals, timeline, statusR, citiesR, products, production, inventoryR] = await Promise.all([
      paidTotals(ids, days),
      paidTimeline(ids, days, pattern),
      query(
        `WITH o AS (${cte})
         SELECT bucket AS status, COUNT(*) AS count
           FROM o
       GROUP BY bucket
       ORDER BY count DESC`, cteArgs),
      query(
        `WITH o AS (${cte})
         SELECT MAX(city) AS city, MAX(state) AS state,
                COUNT(*) AS orders, IFNULL(SUM(amount), 0) AS revenue
           FROM o
          WHERE paid = 1 AND city IS NOT NULL AND TRIM(city) <> ''
       GROUP BY LOWER(TRIM(city))
       ORDER BY revenue DESC
          LIMIT 6`, cteArgs),
      topProducts(ids, days),
      productionSummary(days, pattern),
      query(`SELECT
                COUNT(*) AS total_products,
                SUM(CASE WHEN stock_min IS NOT NULL AND stock_min > 0 AND stock_quantity <= stock_min THEN 1 ELSE 0 END) AS low_stock,
                SUM(CASE WHEN stock_quantity <= 0 THEN 1 ELSE 0 END) AS out_of_stock,
                IFNULL(SUM(stock_quantity * IFNULL(cost, price)), 0) AS inventory_value
               FROM products WHERE is_active = 1`),
    ]);

    const sum = (key) => totals.reduce((s, c) => s + c[key], 0);
    const curRev = sum('revenue'), prevRev = sum('prev_revenue');
    const curOrd = sum('orders'),  prevOrd = sum('prev_orders');

    ok(res, {
      range,
      channel,
      sales: {
        revenue: curRev,
        orders: curOrd,
        aov: curOrd ? Math.round(curRev / curOrd) : 0,
        delta_revenue: pct(curRev, prevRev),
        delta_orders: pct(curOrd, prevOrd),
        timeline,
        by_channel: totals.map((c) => ({
          id: c.id, label: c.label, revenue: c.revenue, orders: c.orders,
          delta_revenue: pct(c.revenue, c.prev_revenue),
        })),
      },
      by_status: statusR.rows.map((r) => ({ status: r.status || 'other', count: num(r.count) })),
      top_cities: citiesR.rows.map((r) => ({ city: r.city, state: r.state, orders: num(r.orders), revenue: num(r.revenue) })),
      top_products: products,
      production,
      inventory: {
        total_products: num(inventoryR.rows[0].total_products),
        low_stock: num(inventoryR.rows[0].low_stock),
        out_of_stock: num(inventoryR.rows[0].out_of_stock),
        inventory_value: num(inventoryR.rows[0].inventory_value),
      },
    });
  } catch (e) {
    fail(res, e, '[GET /api/dashboard/summary]');
  }
});

// ──────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/alerts — Alertas operativas (stock bajo / agotado,
// cosechas pendientes de ingreso al inventario de café verde).
// ──────────────────────────────────────────────────────────────────────────

// Una cosecha queda "pendiente de ingreso" mientras su lot_id no tenga fila en
// green_coffee_inventory (mismo criterio que /admin/inventory-storage).
const PENDING_GREEN_INTAKE_SQL = `
  SELECT h.lot_id, h.farm, h.variety, h.created_at,
         CAST(julianday('now') - julianday(h.created_at) AS INTEGER) AS days_pending
    FROM coffee_harvests h
    LEFT JOIN green_coffee_inventory g ON g.lot_id = h.lot_id
   WHERE g.id IS NULL
   ORDER BY h.created_at ASC
   LIMIT 5`;

dashboardRouter.get('/alerts', async (req, res) => {
  try {
    const alerts = [];
    const [lowStockRes, pendingRes] = await Promise.allSettled([
      query(
        `SELECT id, name, stock_quantity, stock_min FROM products
          WHERE is_active = 1 AND stock_min IS NOT NULL AND stock_min > 0
            AND stock_quantity <= stock_min
          ORDER BY stock_quantity ASC LIMIT 5`
      ),
      query(PENDING_GREEN_INTAKE_SQL),
    ]);

    if (lowStockRes.status === 'fulfilled') {
      for (const p of lowStockRes.value.rows) {
        alerts.push({
          id:          `low_stock_${p.id ?? p.name}`,
          severity:    p.stock_quantity <= 0 ? 'critical' : 'warning',
          title:       `Stock bajo: ${p.name}`,
          description: `${p.stock_quantity} unidades disponibles (mínimo: ${p.stock_min})`,
          action:      { label: 'Ver inventario', href: '/admin/inventario' },
        });
      }
    } else {
      logger.error('[GET /api/dashboard/alerts] stock bajo', lowStockRes.reason);
    }

    if (pendingRes.status === 'fulfilled') {
      for (const h of pendingRes.value.rows) {
        const days = num(h.days_pending);
        const espera = days <= 0 ? 'hoy' : days === 1 ? 'hace 1 día' : `hace ${days} días`;
        alerts.push({
          id:          `pending_green_intake_${h.lot_id}`,
          severity:    days >= 7 ? 'critical' : days >= 3 ? 'warning' : 'info',
          title:       `Ingreso pendiente: lote ${h.lot_id}`,
          description: `Cosecha de ${h.farm} (${h.variety}) recogida ${espera} y aún sin registrar en el inventario de café verde.`,
          action:      { label: 'Registrar ingreso', href: '/admin/inventory-storage' },
        });
      }
    } else {
      logger.error('[GET /api/dashboard/alerts] cosechas pendientes', pendingRes.reason);
    }

    ok(res, alerts);
  } catch (e) {
    fail(res, e, '[GET /api/dashboard/alerts]');
  }
});

// ──────────────────────────────────────────────────────────────────────────
// GET /api/dashboard/activity — Actividad reciente desde audit_logs.
// ──────────────────────────────────────────────────────────────────────────
dashboardRouter.get('/activity', async (req, res) => {
  const limit = Math.min(Number(req.query.limit ?? 10), 50);
  try {
    const logsRes = await query(
      `SELECT al.*,
              COALESCE(NULLIF(TRIM(IFNULL(u.first_name, '') || ' ' || IFNULL(u.last_name, '')), ''), u.name, u.email) AS user_name,
              u.role AS user_role
         FROM audit_logs al
    LEFT JOIN users u ON u.id = al.user_id
        ORDER BY al.created_at DESC
        LIMIT ?`,
      [limit]
    );
    ok(res, logsRes.rows);
  } catch (e) {
    fail(res, e, '[GET /api/dashboard/activity]');
  }
});
