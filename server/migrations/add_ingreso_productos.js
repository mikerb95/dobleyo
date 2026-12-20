import { query } from '../db.js';

/**
 * App de ingreso de productos con IA (/admin/ingreso).
 *
 * - Columnas de ficha técnica en `products`: hasta ahora la variedad y el
 *   puntaje SCA solo existían en `lots`. Un café comprado a terceros entra a
 *   la tienda sin lote, así que el producto los guarda directamente.
 * - `ingreso_analisis`: una fila por ficha ya leída por la IA, indexada por la
 *   huella (SHA-256) del archivo o del texto. Si se vuelve a subir la misma
 *   ficha, se devuelve el resultado guardado y no se paga otra llamada.
 *
 * Idempotente: ADD COLUMN ignora la columna existente; CREATE ... IF NOT EXISTS.
 */
export async function addIngresoProductos() {
  const { rows: tables } = await query(
    `SELECT name FROM sqlite_master WHERE type='table' AND name='products'`
  );
  if (!tables.length) {
    console.log('[Migration] Tabla products no existe aún: se omite add_ingreso_productos.');
    return;
  }

  const columns = [
    { name: 'variety',      def: 'TEXT' },    // Geisha, Caturra, Pink Bourbon...
    { name: 'altitude_min', def: 'INTEGER' }, // msnm
    { name: 'altitude_max', def: 'INTEGER' }, // msnm; igual a min si la ficha da una sola cifra
    { name: 'producer',     def: 'TEXT' },
    { name: 'farm',         def: 'TEXT' },
    { name: 'sca_score',    def: 'REAL' },
    { name: 'brand',        def: 'TEXT' },    // Accesorios: marca
    { name: 'description_en', def: 'TEXT' },
  ];

  for (const col of columns) {
    try {
      await query(`ALTER TABLE products ADD COLUMN ${col.name} ${col.def}`);
      console.log(`  ✓ products.${col.name} añadida`);
    } catch (err) {
      if (!String(err.message).includes('duplicate column')) throw err;
    }
  }

  await query(`CREATE TABLE IF NOT EXISTS ingreso_analisis (
    huella      TEXT NOT NULL,
    tipo        TEXT NOT NULL CHECK (tipo IN ('cafe', 'accesorio')),
    fuente      TEXT NOT NULL,
    modelo      TEXT NOT NULL,
    resultado   TEXT NOT NULL,
    costo_usd   REAL NOT NULL DEFAULT 0,
    usuario_id  INTEGER NOT NULL,
    creada      TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (huella, tipo)
  )`);
}
