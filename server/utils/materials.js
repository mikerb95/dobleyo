/**
 * Material Management: vocabulario compartido por el servidor y el panel.
 *
 * Módulo puro (sin BD ni Node): lo importan server/services/materialService.js
 * y los scripts de las páginas de /admin (Existencias, Movimientos, Traslados,
 * Pérdidas y averías). Un motivo o un tipo nuevo se agrega aquí, una sola vez.
 *
 * Hay tres libros de inventario y ninguno se reemplaza:
 *   - bulk:    café a granel en kg por lote y ubicación (storage_movements).
 *   - product: productos de la tienda en unidades (inventory_movements).
 *   - supply:  insumos de empaque en unidades (packaging_supply_movements).
 */

export const MATERIALS = ['bulk', 'product', 'supply'];

export const MATERIAL_LABEL = {
  bulk: 'Café a granel',
  product: 'Producto de tienda',
  supply: 'Insumo de empaque',
};

export const MATERIAL_UNIT = { bulk: 'kg', product: 'u', supply: 'u' };

export const STOCK_STATE_LABEL = {
  green: 'Verde',
  roasted: 'Tostado',
  packaged: 'Empacado',
};

export const PRODUCT_CATEGORY_LABEL = {
  cafe: 'Café',
  accesorio: 'Accesorio',
  cacao: 'Cacao',
  merchandising: 'Merchandising',
};

export const SUPPLY_TYPE_LABEL = {
  bolsa: 'Bolsa',
  etiqueta: 'Etiqueta',
  valvula: 'Válvula',
  otro: 'Otro',
};

// ── Pérdidas y averías ──────────────────────────────────────────────────────

/**
 * Lista cerrada de motivos de baja. El código se guarda en el libro
 * (`writeoff:<code>` en bodega, `BAJA:<code>` en productos); la etiqueta es lo
 * que se muestra. `needsNote`: el motivo no se entiende sin una nota.
 */
export const WRITE_OFF_REASONS = [
  { code: 'damage', label: 'Daño o avería' },
  { code: 'shrinkage', label: 'Merma' },
  { code: 'expired', label: 'Vencido' },
  { code: 'contamination', label: 'Contaminación o plaga' },
  { code: 'missing', label: 'Faltante' },
  { code: 'other', label: 'Otro', needsNote: true },
];

export const WRITE_OFF_CODES = WRITE_OFF_REASONS.map((r) => r.code);

export const WRITE_OFF_NOTE_MAX = 500;

export function writeOffLabel(code) {
  return WRITE_OFF_REASONS.find((r) => r.code === code)?.label ?? null;
}

/** Prefijo del `reason_code` de una baja en storage_movements. */
export const BULK_WRITE_OFF_PREFIX = 'writeoff:';
/** Prefijo de la `reference` de una baja en inventory_movements. */
export const PRODUCT_WRITE_OFF_PREFIX = 'BAJA:';
/** `source_table` de una baja (storage_movements y packaging_supply_movements). */
export const WRITE_OFF_SOURCE = 'material_writeoff';

/**
 * Revisa una baja antes de tocar la base y devuelve todos los problemas, cada
 * uno con su campo ('material', 'quantity', 'reason', 'notes') y el mensaje en
 * es-CO. El formulario marca cada campo; el servidor responde con el primero.
 */
export function writeOffProblems({ material, reason, quantity, notes }) {
  const out = [];
  if (!MATERIALS.includes(material)) out.push({ field: 'material', message: 'Elija qué material se da de baja.' });
  const qty = Number(quantity);
  if (quantity === '' || quantity == null || !Number.isFinite(qty) || qty <= 0) {
    out.push({ field: 'quantity', message: 'La cantidad debe ser mayor que cero.' });
  } else if (material !== 'bulk' && !Number.isInteger(qty)) {
    out.push({ field: 'quantity', message: 'La cantidad va en unidades enteras.' });
  }
  const def = WRITE_OFF_REASONS.find((r) => r.code === reason);
  if (!def) out.push({ field: 'reason', message: 'Elija el motivo de la baja.' });
  const note = String(notes ?? '').trim();
  if (note.length > WRITE_OFF_NOTE_MAX) {
    out.push({ field: 'notes', message: `La nota admite hasta ${WRITE_OFF_NOTE_MAX} caracteres.` });
  } else if (def?.needsNote && note.length < 5) {
    out.push({ field: 'notes', message: 'Con el motivo "Otro" describa qué pasó (mínimo 5 caracteres).' });
  }
  return out;
}

/** Primer problema de la baja, o null si se puede registrar. */
export function validateWriteOff(input) {
  return writeOffProblems(input)[0]?.message ?? null;
}

// ── Movimientos ─────────────────────────────────────────────────────────────

/** Tipos con que el panel agrupa los movimientos de los tres libros. */
export const MOVEMENT_KINDS = ['entrada', 'salida', 'traslado', 'ajuste', 'baja', 'conteo'];

export const MOVEMENT_KIND_LABEL = {
  entrada: 'Entrada',
  salida: 'Salida',
  traslado: 'Traslado',
  ajuste: 'Ajuste',
  baja: 'Baja',
  conteo: 'Conteo',
};

/** Clase `.status--*` del panel para cada tipo (punto + texto). */
export const MOVEMENT_KIND_STATUS = {
  entrada: 'ok',
  salida: 'info',
  traslado: 'confirmed',
  ajuste: 'warn',
  baja: 'error',
  conteo: 'warn',
};

/** Etiquetas de los `reason_code` del libro de bodega. */
const BULK_REASON_LABEL = {
  harvest_intake: 'Llegada de cosecha',
  sent_to_roasting: 'Envío a tostión',
  roast_intake: 'Recepción de tostado',
  packaging: 'Empaque',
  opening_balance: 'Inventario inicial',
  transfer_manual: 'Traslado',
  adjustment_manual: 'Ajuste manual',
  backfill: 'Historial migrado',
};

/**
 * Texto del motivo de un movimiento de bodega: baja (`writeoff:<code>`),
 * conteo (`count:<número>`) o un código del pipeline.
 */
export function bulkReasonLabel(reasonCode) {
  const code = String(reasonCode ?? '');
  if (!code) return null;
  if (code.startsWith(BULK_WRITE_OFF_PREFIX)) {
    return writeOffLabel(code.slice(BULK_WRITE_OFF_PREFIX.length)) ?? 'Baja';
  }
  if (code.startsWith('count:')) return `Conteo ${code.slice('count:'.length)}`;
  return BULK_REASON_LABEL[code] ?? code;
}

/**
 * Expresiones SQL que clasifican cada fila de los libros en un tipo de
 * MOVEMENT_KINDS. Viven aquí, junto al vocabulario, para que el tipo que filtra
 * el servidor y el que pinta el panel sean el mismo.
 */
export const KIND_SQL = {
  bulk: `CASE
      WHEN substr(COALESCE(m.reason_code, ''), 1, ${BULK_WRITE_OFF_PREFIX.length}) = '${BULK_WRITE_OFF_PREFIX}' THEN 'baja'
      WHEN m.movement_type = 'receipt' THEN 'entrada'
      WHEN m.movement_type = 'issue' THEN 'salida'
      WHEN m.movement_type = 'transfer' THEN 'traslado'
      WHEN m.movement_type = 'adjustment' THEN 'ajuste'
      WHEN m.movement_type = 'count_correction' THEN 'conteo'
    END`,
  product: `CASE im.movement_type
      WHEN 'entrada' THEN 'entrada'
      WHEN 'devolucion' THEN 'entrada'
      WHEN 'salida' THEN 'salida'
      WHEN 'ajuste' THEN 'ajuste'
      WHEN 'merma' THEN 'baja'
    END`,
  supply: `CASE
      WHEN COALESCE(sm.source_table, '') = '${WRITE_OFF_SOURCE}' THEN 'baja'
      WHEN sm.movement_type = 'entrada' THEN 'entrada'
      WHEN sm.movement_type = 'salida' THEN 'salida'
      WHEN sm.movement_type = 'ajuste' THEN 'ajuste'
    END`,
};

/** Nombre legible de una presentación de producto ("250 g · Grano entero"). */
export function variantLabel(v) {
  if (!v) return null;
  const parts = [v.size_label, v.grind_label].map((s) => String(s ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}
