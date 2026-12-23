import { query } from '../db.js';

/**
 * Facturas de proveedor en la app de ingreso (/admin/ingreso).
 *
 * - `ingreso_facturas_analisis`: caché de las facturas leídas por la IA (foto
 *   o PDF), indexada por la huella del archivo y la versión de lo que se le
 *   pide al modelo. Tabla aparte porque `ingreso_analisis` solo acepta café y
 *   accesorio (CHECK de SQLite, que no se puede cambiar sin rehacer la tabla).
 * - Índice de `purchase_invoices` por proveedor y número de factura del
 *   proveedor: así se encuentra rápido una factura que ya se registró y no se
 *   suma dos veces al inventario.
 *
 * Idempotente: CREATE ... IF NOT EXISTS.
 */
export async function addFacturaProveedor() {
  await query(`CREATE TABLE IF NOT EXISTS ingreso_facturas_analisis (
    huella      TEXT PRIMARY KEY,
    fuente      TEXT NOT NULL,
    modelo      TEXT NOT NULL,
    resultado   TEXT NOT NULL,
    costo_usd   REAL NOT NULL DEFAULT 0,
    usuario_id  INTEGER NOT NULL,
    creada      TEXT NOT NULL DEFAULT (datetime('now'))
  )`);

  const { rows } = await query(`SELECT name FROM sqlite_master WHERE type='table' AND name='purchase_invoices'`);
  if (!rows.length) {
    console.log('[Migration] Tabla purchase_invoices no existe aún: se omite su índice por proveedor.');
    return;
  }
  await query(`CREATE INDEX IF NOT EXISTS idx_purchase_invoices_supplier_number
    ON purchase_invoices(supplier_id, supplier_invoice_number)`);
}
