/**
 * Material Management: consulta de existencias y movimientos de los tres
 * libros de inventario, y bajas por pérdida o avería.
 *
 * No hay tablas nuevas. Cada libro sigue siendo la verdad de lo suyo:
 *   - Café a granel (kg por lote y ubicación): storage_movements / storage_quants.
 *     Toda escritura pasa por postMovement() de storageService (AGENTS.md 3.6).
 *   - Productos de tienda (unidades): products / product_variants + inventory_movements.
 *     Todo cambio pide scheduleStockSync() para MercadoLibre (AGENTS.md 3.14).
 *   - Insumos de empaque (unidades): packaging_supplies + packaging_supply_movements.
 *
 * "En proceso" no es un libro: el café enviado a tostión sale de bodega al
 * enviarse y vive en roasting_batches hasta que vuelve; el tostado recibido y
 * sin ubicar vive en roasted_coffee. Aquí solo se leen.
 *
 * Las funciones lanzan Error con { status, message } como storageService.
 */
import { query, withTransaction } from '../db.js';
import { logAudit } from './audit.js';
import { postMovement, STOCK_STATES } from './storageService.js';
import { scheduleStockSync } from './mlStock.js';
import { humanizeFarm, MAQUILA_LATE_DAYS, ROASTED_UNPLACED_LATE_DAYS } from './workflowService.js';
import { codeLabel, VARIETY_LABELS, PROCESS_LABELS, ROAST_LABELS } from '../utils/lotLabels.js';
import {
  KIND_SQL, MOVEMENT_KINDS, MATERIALS, BULK_WRITE_OFF_PREFIX, PRODUCT_WRITE_OFF_PREFIX,
  WRITE_OFF_SOURCE, validateWriteOff, writeOffLabel, variantLabel,
} from '../utils/materials.js';

const EPS = 0.0001;
const round3 = (n) => Math.round((Number(n) || 0) * 1000) / 1000;
const int = (n) => Number.parseInt(n, 10) || 0;

function bizError(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

/** Comodín de LIKE con los caracteres especiales escapados (ESCAPE '\'). */
function likeTerm(q) {
  const term = String(q ?? '').trim().slice(0, 80);
  if (!term) return null;
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Días completos entre una fecha UTC de la base y ahora. */
function daysSince(dbDate, now = Date.now()) {
  if (!dbDate) return null;
  const iso = /[zZ]|[+-]\d\d:?\d\d$/.test(dbDate) ? dbDate : `${String(dbDate).replace(' ', 'T')}Z`;
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 86_400_000));
}

const userNameSql = (alias) => `COALESCE(
  NULLIF(TRIM(COALESCE(${alias}.first_name, '') || ' ' || COALESCE(${alias}.last_name, '')), ''),
  ${alias}.email)`;

// ── Existencias: café a granel ──────────────────────────────────────────────

/**
 * Existencias de café a granel por lote, estado y ubicación (quants > 0).
 * Los totales los suma el servidor sobre el conjunto filtrado.
 */
export async function listBulkStock({ state, zoneId, q } = {}) {
  const where = ['q.qty_kg > ?'];
  const args = [EPS];
  if (state) {
    if (!STOCK_STATES.includes(state)) throw bizError(400, `Estado inválido: ${state}`);
    where.push('q.stock_state = ?');
    args.push(state);
  }
  if (zoneId) { where.push('z.id = ?'); args.push(int(zoneId)); }
  const term = likeTerm(q);
  if (term) {
    where.push(`(q.lot_id LIKE ? ESCAPE '\\' OR l.code LIKE ? ESCAPE '\\' OR l.name LIKE ? ESCAPE '\\'
                 OR h.variety LIKE ? ESCAPE '\\' OR COALESCE(f.name, h.farm) LIKE ? ESCAPE '\\')`);
    args.push(term, term, term, term, term);
  }

  const { rows } = await query(
    `SELECT q.lot_id, q.stock_state, q.qty_kg, q.container_count, q.updated_at,
            l.id AS location_id, l.code AS location_code, l.name AS location_name,
            l.is_blocked, l.block_reason,
            z.id AS zone_id, z.name AS zone_name, z.zone_type,
            w.name AS warehouse_name,
            h.farm AS farm_slug, f.name AS farm_name, h.variety, h.process
       FROM storage_quants q
       JOIN storage_locations l ON l.id = q.location_id
       JOIN storage_zones z     ON z.id = l.zone_id
       JOIN warehouses w        ON w.id = z.warehouse_id
  LEFT JOIN coffee_harvests h   ON h.lot_id = q.lot_id
  LEFT JOIN farms f             ON f.slug = h.farm
      WHERE ${where.join(' AND ')}
      ORDER BY CASE q.stock_state WHEN 'green' THEN 0 WHEN 'roasted' THEN 1 ELSE 2 END,
               q.lot_id, l.sort_order, l.code
      LIMIT 1000`,
    args
  );

  const data = rows.map((r) => ({
    lot_id: r.lot_id,
    stock_state: r.stock_state,
    qty_kg: round3(r.qty_kg),
    container_count: int(r.container_count),
    last_movement_at: r.updated_at,
    location: {
      id: r.location_id, code: r.location_code, name: r.location_name,
      zone_id: r.zone_id, zone_name: r.zone_name, warehouse_name: r.warehouse_name,
      is_blocked: Boolean(r.is_blocked), block_reason: r.block_reason || null,
    },
    coffee: r.farm_slug
      ? {
        farm: r.farm_name || humanizeFarm(r.farm_slug),
        variety: codeLabel(VARIETY_LABELS, r.variety),
        process: codeLabel(PROCESS_LABELS, r.process),
      }
      : null,
  }));

  const totals = { green: 0, roasted: 0, packaged: 0, all: 0 };
  for (const r of data) {
    totals[r.stock_state] = round3(totals[r.stock_state] + r.qty_kg);
    totals.all = round3(totals.all + r.qty_kg);
  }
  const lots = new Set(data.map((r) => r.lot_id)).size;

  return { data, totals, lots };
}

// ── En proceso ──────────────────────────────────────────────────────────────

/**
 * Café que no está en un estante: enviado a la tostadora y aún sin recibir,
 * y tostado recibido que todavía no se ubica en bodega. Los atrasos usan los
 * mismos umbrales de "Qué sigue" (workflowService).
 */
export async function listInProcess({ now = Date.now() } = {}) {
  const [roasting, unplaced] = await Promise.all([
    query(
      `SELECT rb.id, rb.lot_id, rb.quantity_sent_kg, rb.created_at, rb.notes,
              h.farm AS farm_slug, f.name AS farm_name, h.variety,
              (SELECT GROUP_CONCAT(l.code, ', ')
                 FROM storage_movements m
                 JOIN storage_locations l ON l.id = m.from_location_id
                WHERE m.source_table = 'roasting_batches' AND m.source_id = CAST(rb.id AS TEXT)) AS from_codes
         FROM roasting_batches rb
    LEFT JOIN coffee_harvests h ON h.lot_id = rb.lot_id
    LEFT JOIN farms f           ON f.slug = h.farm
        WHERE rb.status = 'in_roasting'
        ORDER BY rb.created_at ASC, rb.id ASC`
    ),
    query(
      `SELECT rc.id, rb.lot_id, rc.weight_kg, rc.roast_level, rc.created_at,
              h.farm AS farm_slug, f.name AS farm_name, h.variety
         FROM roasted_coffee rc
         JOIN roasting_batches rb   ON rb.id = rc.roasting_id
    LEFT JOIN coffee_harvests h ON h.lot_id = rb.lot_id
    LEFT JOIN farms f           ON f.slug = h.farm
        WHERE rc.status = 'ready_for_storage'
        ORDER BY rc.created_at ASC, rc.id ASC`
    ),
  ]);

  const coffee = (r) => (r.farm_slug
    ? { farm: r.farm_name || humanizeFarm(r.farm_slug), variety: codeLabel(VARIETY_LABELS, r.variety) }
    : null);

  const atRoaster = roasting.rows.map((r) => {
    const days = daysSince(r.created_at, now);
    return {
      roasting_id: r.id,
      lot_id: r.lot_id,
      qty_kg: round3(r.quantity_sent_kg),
      sent_at: r.created_at,
      days,
      late: days != null && days > MAQUILA_LATE_DAYS,
      from_codes: r.from_codes || null,
      notes: r.notes || null,
      coffee: coffee(r),
    };
  });
  const receivedUnplaced = unplaced.rows.map((r) => {
    const days = daysSince(r.created_at, now);
    return {
      roasted_id: r.id,
      lot_id: r.lot_id,
      qty_kg: round3(r.weight_kg),
      roast_level: codeLabel(ROAST_LABELS, r.roast_level),
      received_at: r.created_at,
      days,
      late: days != null && days > ROASTED_UNPLACED_LATE_DAYS,
      coffee: coffee(r),
    };
  });

  const sum = (list) => round3(list.reduce((s, r) => s + r.qty_kg, 0));
  return {
    at_roaster: atRoaster,
    received_unplaced: receivedUnplaced,
    totals: { at_roaster_kg: sum(atRoaster), received_unplaced_kg: sum(receivedUnplaced) },
    thresholds: { maquila_late_days: MAQUILA_LATE_DAYS, unplaced_late_days: ROASTED_UNPLACED_LATE_DAYS },
  };
}

// ── Existencias: productos de tienda ────────────────────────────────────────

// Un producto con presentaciones activas vende por presentación: su existencia
// es la suma de ellas (mismo criterio que AVAILABLE_SQL de routes/stock.js).
const PRODUCT_UNITS_SQL = `CASE
    WHEN (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) > 0
      THEN COALESCE((SELECT SUM(v.stock_quantity) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1), 0)
    ELSE p.stock_quantity
  END`;

export const PRODUCT_FILTERS = ['all', 'active', 'hidden', 'out', 'low'];

export async function listProductStock({ show = 'all', category, q } = {}) {
  if (!PRODUCT_FILTERS.includes(show)) throw bizError(400, `Filtro inválido: ${show}`);
  const where = [];
  const args = [];
  if (category) { where.push('p.category = ?'); args.push(String(category)); }
  const term = likeTerm(q);
  if (term) {
    where.push(`(p.name LIKE ? ESCAPE '\\' OR COALESCE(p.sku, '') LIKE ? ESCAPE '\\' OR p.id LIKE ? ESCAPE '\\')`);
    args.push(term, term, term);
  }
  if (show === 'active') where.push('p.is_active = 1');
  if (show === 'hidden') where.push('p.is_active = 0');
  if (show === 'out') where.push(`p.is_active = 1 AND (${PRODUCT_UNITS_SQL}) <= 0`);
  if (show === 'low') where.push(`COALESCE(p.stock_min, 0) > 0 AND (${PRODUCT_UNITS_SQL}) <= p.stock_min`);

  const { rows } = await query(
    `SELECT p.id, p.sku, p.name, p.category, p.is_active, p.stock_quantity, p.stock_min,
            (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS active_variants,
            ${PRODUCT_UNITS_SQL} AS units
       FROM products p
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY p.is_active DESC, p.name ASC
      LIMIT 500`,
    args
  );

  const ids = rows.filter((r) => int(r.active_variants) > 0).map((r) => r.id);
  const variantsByProduct = new Map();
  if (ids.length) {
    const { rows: vs } = await query(
      `SELECT id, product_id, size_label, grind_label, stock_quantity
         FROM product_variants
        WHERE is_active = 1 AND product_id IN (${ids.map(() => '?').join(', ')})
        ORDER BY product_id, sort_order, id`,
      ids
    );
    for (const v of vs) {
      if (!variantsByProduct.has(v.product_id)) variantsByProduct.set(v.product_id, []);
      variantsByProduct.get(v.product_id).push({
        id: v.id, label: variantLabel(v) || `Presentación ${v.id}`, units: int(v.stock_quantity),
      });
    }
  }

  const data = rows.map((r) => {
    const units = int(r.units);
    const min = int(r.stock_min);
    return {
      id: r.id,
      sku: r.sku || null,
      name: r.name,
      category: r.category,
      is_active: Boolean(r.is_active),
      units,
      stock_min: min,
      below_min: min > 0 && units <= min,
      variants: variantsByProduct.get(r.id) || [],
    };
  });

  return {
    data,
    totals: {
      products: data.length,
      units: data.reduce((s, r) => s + r.units, 0),
      with_stock: data.filter((r) => r.units > 0).length,
    },
  };
}

// ── Existencias: insumos de empaque ─────────────────────────────────────────

export async function listSupplyStock({ q } = {}) {
  const where = ['is_active = 1'];
  const args = [];
  const term = likeTerm(q);
  if (term) {
    where.push(`(name LIKE ? ESCAPE '\\' OR COALESCE(sku, '') LIKE ? ESCAPE '\\')`);
    args.push(term, term);
  }
  const { rows } = await query(
    `SELECT id, sku, name, type, size_label, stock_units, stock_min, supplier
       FROM packaging_supplies
      WHERE ${where.join(' AND ')}
      ORDER BY type, size_label, name
      LIMIT 500`,
    args
  );
  const data = rows.map((r) => {
    const units = int(r.stock_units);
    const min = int(r.stock_min);
    return {
      id: r.id, sku: r.sku || null, name: r.name, type: r.type, size_label: r.size_label || null,
      supplier: r.supplier || null, units, stock_min: min,
      // El stock de insumos puede quedar negativo (AGENTS.md 3.7): es un faltante.
      short: units < 0,
      below_min: min > 0 && units <= min,
    };
  });
  return {
    data,
    totals: {
      supplies: data.length,
      units: data.reduce((s, r) => s + Math.max(0, r.units), 0),
      below_min: data.filter((r) => r.below_min || r.short).length,
    },
  };
}

// ── Resumen para la franja de Existencias ───────────────────────────────────

export async function getOverview() {
  const [bulk, process, products, supplies] = await Promise.all([
    query(
      `SELECT stock_state, SUM(qty_kg) AS kg, COUNT(DISTINCT lot_id) AS lots
         FROM storage_quants WHERE qty_kg > ? GROUP BY stock_state`, [EPS]
    ),
    listInProcess(),
    query(
      `SELECT COUNT(*) AS n, COALESCE(SUM(units), 0) AS units
         FROM (SELECT ${PRODUCT_UNITS_SQL} AS units FROM products p) t
        WHERE units > 0`
    ),
    query(
      `SELECT COALESCE(SUM(CASE WHEN stock_units > 0 THEN stock_units ELSE 0 END), 0) AS units,
              SUM(CASE WHEN stock_units < 0 OR (stock_min > 0 AND stock_units <= stock_min) THEN 1 ELSE 0 END) AS attention
         FROM packaging_supplies WHERE is_active = 1`
    ),
  ]);

  const byState = { green: { kg: 0, lots: 0 }, roasted: { kg: 0, lots: 0 }, packaged: { kg: 0, lots: 0 } };
  for (const r of bulk.rows) {
    if (byState[r.stock_state]) byState[r.stock_state] = { kg: round3(r.kg), lots: int(r.lots) };
  }

  return {
    bulk: byState,
    in_process: {
      at_roaster_kg: process.totals.at_roaster_kg,
      at_roaster_batches: process.at_roaster.length,
      received_unplaced_kg: process.totals.received_unplaced_kg,
      received_unplaced_count: process.received_unplaced.length,
    },
    products: { with_stock: int(products.rows[0]?.n), units: int(products.rows[0]?.units) },
    supplies: { units: int(supplies.rows[0]?.units), attention: int(supplies.rows[0]?.attention) },
  };
}

// ── Movimientos de los tres libros ──────────────────────────────────────────

/** Subconsultas normalizadas: mismas columnas en los tres libros. */
const MOVEMENT_SQL = {
  bulk: `
    SELECT 'bulk' AS material,
           'b' || m.id AS uid,
           datetime(m.performed_at) AS at,
           ${KIND_SQL.bulk} AS kind,
           m.lot_id AS item,
           m.stock_state AS detail,
           CASE WHEN m.from_location_id IS NULL THEN m.qty_kg
                WHEN m.to_location_id IS NULL THEN -m.qty_kg
                ELSE m.qty_kg END AS qty,
           'kg' AS unit,
           fl.code AS from_code,
           tl.code AS to_code,
           m.reason_code AS reason_code,
           NULL AS reason,
           m.notes AS notes,
           ${userNameSql('ub')} AS user_name
      FROM storage_movements m
 LEFT JOIN storage_locations fl ON fl.id = m.from_location_id
 LEFT JOIN storage_locations tl ON tl.id = m.to_location_id
 LEFT JOIN users ub ON ub.id = m.performed_by`,
  product: `
    SELECT 'product' AS material,
           'p' || im.id AS uid,
           datetime(im.created_at) AS at,
           ${KIND_SQL.product} AS kind,
           COALESCE(p.name, im.product_id) AS item,
           NULLIF(TRIM(COALESCE(v.size_label, '') || CASE WHEN v.grind_label IS NOT NULL AND v.size_label IS NOT NULL THEN ' · ' ELSE '' END || COALESCE(v.grind_label, '')), '') AS detail,
           im.quantity_after - im.quantity_before AS qty,
           'u' AS unit,
           NULL AS from_code,
           NULL AS to_code,
           im.reference AS reason_code,
           im.reason AS reason,
           im.notes AS notes,
           ${userNameSql('up')} AS user_name
      FROM inventory_movements im
 LEFT JOIN products p ON p.id = im.product_id
 LEFT JOIN product_variants v ON v.id = im.variant_id
 LEFT JOIN users up ON up.id = im.user_id`,
  supply: `
    SELECT 'supply' AS material,
           's' || sm.id AS uid,
           datetime(sm.created_at) AS at,
           ${KIND_SQL.supply} AS kind,
           COALESCE(ps.name, 'Insumo ' || sm.supply_id) AS item,
           ps.size_label AS detail,
           sm.quantity_after - sm.quantity_before AS qty,
           'u' AS unit,
           NULL AS from_code,
           NULL AS to_code,
           sm.source_table AS reason_code,
           sm.reason AS reason,
           NULL AS notes,
           ${userNameSql('us')} AS user_name
      FROM packaging_supply_movements sm
 LEFT JOIN packaging_supplies ps ON ps.id = sm.supply_id
 LEFT JOIN users us ON us.id = sm.user_id`,
};

/**
 * Historial unificado, más reciente primero, paginado en el servidor.
 * `from`/`to` son días de Colombia (YYYY-MM-DD); la base guarda UTC.
 */
export async function listMovements({ material, kind, from, to, q, limit = 50, offset = 0 } = {}) {
  if (material && !MATERIALS.includes(material)) throw bizError(400, `Material inválido: ${material}`);
  if (kind && !MOVEMENT_KINDS.includes(kind)) throw bizError(400, `Tipo inválido: ${kind}`);
  const day = /^\d{4}-\d{2}-\d{2}$/;
  if (from && !day.test(from)) throw bizError(400, 'Fecha inicial inválida');
  if (to && !day.test(to)) throw bizError(400, 'Fecha final inválida');

  const parts = (material ? [material] : MATERIALS).map((m) => MOVEMENT_SQL[m]);
  const where = [];
  const args = [];
  if (kind) { where.push('kind = ?'); args.push(kind); }
  // Colombia es UTC-5 todo el año: el día local empieza a las 05:00 UTC.
  if (from) { where.push(`at >= datetime(?, '+5 hours')`); args.push(`${from} 00:00:00`); }
  if (to) { where.push(`at < datetime(?, '+1 day', '+5 hours')`); args.push(`${to} 00:00:00`); }
  const term = likeTerm(q);
  if (term) {
    where.push(`(item LIKE ? ESCAPE '\\' OR COALESCE(detail, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(from_code, '') LIKE ? ESCAPE '\\' OR COALESCE(to_code, '') LIKE ? ESCAPE '\\'
                 OR COALESCE(notes, '') LIKE ? ESCAPE '\\' OR COALESCE(reason, '') LIKE ? ESCAPE '\\')`);
    args.push(term, term, term, term, term, term);
  }

  const base = `FROM (${parts.join('\nUNION ALL\n')}) mv ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`;
  const lim = Math.min(Math.max(int(limit) || 50, 1), 200);
  const off = Math.max(int(offset), 0);

  const [rows, count] = await Promise.all([
    query(`SELECT * ${base} ORDER BY at DESC, uid DESC LIMIT ? OFFSET ?`, [...args, lim, off]),
    query(`SELECT COUNT(*) AS n ${base}`, args),
  ]);

  return {
    data: rows.rows.map((r) => ({
      uid: r.uid,
      material: r.material,
      at: r.at,
      kind: r.kind,
      item: r.item,
      detail: r.detail || null,
      qty: r.unit === 'kg' ? round3(r.qty) : int(r.qty),
      unit: r.unit,
      from_code: r.from_code || null,
      to_code: r.to_code || null,
      reason_code: r.reason_code || null,
      reason: r.reason || null,
      notes: r.notes || null,
      user_name: r.user_name || null,
    })),
    total: int(count.rows[0]?.n),
    limit: lim,
    offset: off,
  };
}

// ── Pérdidas y averías ──────────────────────────────────────────────────────

/**
 * Da de baja una cantidad por pérdida o avería, en el libro que corresponde.
 * Nunca borra ni edita movimientos: asienta una salida con el motivo.
 *
 * @param {object} p
 * @param {'bulk'|'product'|'supply'} p.material
 * @param {string} p.reason   código de WRITE_OFF_REASONS
 * @param {number} p.quantity kg (granel) o unidades enteras
 * @param {string} [p.notes]
 * @param {string} [p.locationCode] [p.lotId] [p.stockState]  granel
 * @param {string} [p.productId] [p.variantId]                producto
 * @param {number} [p.supplyId]                                insumo
 * @param {string} [p.movementUid]  idempotencia del granel (ver AGENTS.md 3.6)
 */
export async function writeOff(p) {
  const problem = validateWriteOff(p);
  if (problem) throw bizError(422, problem);
  const note = String(p.notes ?? '').trim() || null;
  const label = writeOffLabel(p.reason);

  if (p.material === 'bulk') return writeOffBulk({ ...p, note, label });
  if (p.material === 'product') return writeOffProduct({ ...p, note, label });
  return writeOffSupply({ ...p, note, label });
}

async function writeOffBulk({ locationCode, lotId, stockState, quantity, reason, note, label, movementUid, user }) {
  if (!locationCode || !lotId) throw bizError(422, 'Elija el lote y la ubicación.');
  if (!STOCK_STATES.includes(stockState)) throw bizError(422, 'Estado del café inválido.');

  // postMovement valida que la ubicación esté activa y sin bloqueo, y que haya
  // existencia suficiente del lote en ese estado, dentro de la transacción.
  const result = await postMovement({
    type: 'issue', from: locationCode, lotId, stockState, qtyKg: Number(quantity),
    reasonCode: `${BULK_WRITE_OFF_PREFIX}${reason}`, notes: note,
    sourceTable: WRITE_OFF_SOURCE, movementUid, user,
  });

  if (!result.idempotent) {
    await logAudit(user?.id, 'write_off', 'storage_movement', result.movementId, {
      location: result.from, lot_id: lotId, stock_state: stockState, qty_kg: result.qtyKg,
      reason, notes: note,
    });
  }
  return {
    material: 'bulk', movement_id: result.movementId, idempotent: Boolean(result.idempotent),
    item: lotId, location: result.from ?? locationCode, qty: result.qtyKg ?? round3(quantity), unit: 'kg', reason: label,
  };
}

async function writeOffProduct({ productId, variantId, quantity, reason, note, label, user }) {
  if (!productId) throw bizError(422, 'Elija el producto.');
  const units = Number(quantity);

  const out = await withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT p.id, p.name, p.stock_quantity,
              (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS variants
         FROM products p WHERE p.id = ?`,
      [String(productId)]
    );
    if (!rows.length) throw bizError(404, 'Producto no encontrado.');
    const product = rows[0];
    const hasVariants = int(product.variants) > 0;

    let variant = null;
    if (hasVariants) {
      if (!variantId) throw bizError(409, `${product.name} se vende por presentaciones: elija cuál se da de baja.`);
      const v = await tx.query(
        `SELECT id, size_label, grind_label, stock_quantity FROM product_variants
          WHERE id = ? AND product_id = ? AND is_active = 1`,
        [int(variantId), product.id]
      );
      if (!v.rows.length) throw bizError(404, 'Esa presentación no es de este producto o está inactiva.');
      variant = v.rows[0];
    } else if (variantId) {
      throw bizError(422, `${product.name} no tiene presentaciones.`);
    }

    const before = int(variant ? variant.stock_quantity : product.stock_quantity);
    if (units > before) {
      throw bizError(409, `Existencia insuficiente: hay ${before} unidades y se intenta dar de baja ${units}.`,
        { available: before, requested: units });
    }
    const after = before - units;

    // La condición sobre el valor leído evita pisar una venta que entre al
    // mismo tiempo: si cambió, no se escribe nada.
    const upd = variant
      ? await tx.query('UPDATE product_variants SET stock_quantity = ? WHERE id = ? AND stock_quantity = ?',
        [after, variant.id, before])
      : await tx.query(
        "UPDATE products SET stock_quantity = ?, updated_at = datetime('now') WHERE id = ? AND stock_quantity = ?",
        [after, product.id, before]);
    if (!upd.rowCount) throw bizError(409, 'La existencia cambió mientras tanto (quizá entró una venta). Vuelva a intentarlo.');

    const mv = await tx.query(
      `INSERT INTO inventory_movements
         (product_id, variant_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, notes, user_id)
       VALUES (?, ?, 'merma', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      [product.id, variant?.id ?? null, units, before, after, label,
       `${PRODUCT_WRITE_OFF_PREFIX}${reason}`, note, user?.id ?? null]
    );
    return {
      movementId: mv.rows[0].id, before, after,
      name: product.name, variant: variant ? variantLabel(variant) : null, productId: product.id,
    };
  });

  scheduleStockSync([out.productId]);
  await logAudit(user?.id, 'write_off', 'product', out.productId, {
    variant: out.variant, stockBefore: out.before, stockAfter: out.after, reason, notes: note,
  });
  return {
    material: 'product', movement_id: out.movementId, item: out.name, detail: out.variant,
    qty: units, unit: 'u', before: out.before, after: out.after, reason: label,
  };
}

async function writeOffSupply({ supplyId, quantity, reason, note, label, user }) {
  if (!supplyId) throw bizError(422, 'Elija el insumo.');
  const units = Number(quantity);

  const out = await withTransaction(async (tx) => {
    const { rows } = await tx.query(
      'SELECT id, name, size_label, stock_units, unit_cost_cop FROM packaging_supplies WHERE id = ? AND is_active = 1',
      [int(supplyId)]
    );
    if (!rows.length) throw bizError(404, 'Insumo no encontrado o inactivo.');
    const supply = rows[0];
    const before = int(supply.stock_units);
    if (units > before) {
      throw bizError(409, `Existencia insuficiente: hay ${before} unidades y se intenta dar de baja ${units}.`,
        { available: before, requested: units });
    }
    const after = before - units;
    const upd = await tx.query(
      "UPDATE packaging_supplies SET stock_units = ?, updated_at = datetime('now') WHERE id = ? AND stock_units = ?",
      [after, supply.id, before]
    );
    if (!upd.rowCount) throw bizError(409, 'La existencia cambió mientras tanto. Vuelva a intentarlo.');
    const mv = await tx.query(
      `INSERT INTO packaging_supply_movements
         (supply_id, movement_type, quantity, quantity_before, quantity_after, unit_cost_cop,
          reason, source_table, user_id, created_at)
       VALUES (?, 'salida', ?, ?, ?, ?, ?, ?, ?, datetime('now')) RETURNING id`,
      [supply.id, units, before, after, supply.unit_cost_cop, note ? `${label}: ${note}` : label,
       WRITE_OFF_SOURCE, user?.id ?? null]
    );
    return { movementId: mv.rows[0].id, before, after, name: supply.name, size: supply.size_label || null };
  });

  await logAudit(user?.id, 'write_off', 'packaging_supply', supplyId, {
    stockBefore: out.before, stockAfter: out.after, reason, notes: note,
  });
  return {
    material: 'supply', movement_id: out.movementId, item: out.name, detail: out.size,
    qty: units, unit: 'u', before: out.before, after: out.after, reason: label,
  };
}
