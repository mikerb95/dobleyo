// Migración: idioma del pedido en customer_orders.
// - lang: 'es' o 'en', el del sitio donde se hizo la compra. Decide el idioma
//   de los correos del pedido (confirmación, despacho, novedad, entregado y
//   cambios de estado) y a qué sitio llevan sus enlaces. NULL = español (los
//   pedidos anteriores a esta columna).
import { query } from '../db.js';

export async function addOrderLang() {
  const existing = await query(`SELECT name FROM pragma_table_info('customer_orders')`);
  const names = new Set(existing.rows.map((r) => r.name));
  if (names.has('lang')) return;
  await query(`ALTER TABLE customer_orders ADD COLUMN lang TEXT`);
  console.log('[Migration] columna customer_orders.lang añadida.');
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  import('dotenv/config').then(() =>
    addOrderLang().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); })
  );
}
