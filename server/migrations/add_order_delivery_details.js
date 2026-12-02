// Migración: datos de entrega y cotización elegida en customer_orders.
// - shipping_neighborhood / shipping_reference: barrio e indicaciones del
//   checkout. Van a la guía de Envia (district y reference).
// - shipping_notes: nota del cliente para la transportadora (comentarios de la guía).
// - quoted_carrier_id / quoted_carrier_name / quoted_eta_days /
//   quoted_shipping_cost_cop: la oferta de Envia que vio el cliente, para que
//   /admin/envios genere la guía con la misma transportadora. El costo se guarda
//   aunque el envío sea gratis para el cliente (shipping_cop = 0).
import { query } from '../db.js';

const COLUMNS = [
  ['shipping_neighborhood', 'TEXT'],
  ['shipping_reference', 'TEXT'],
  ['shipping_notes', 'TEXT'],
  ['quoted_carrier_id', 'TEXT'],
  ['quoted_carrier_name', 'TEXT'],
  ['quoted_eta_days', 'INTEGER'],
  ['quoted_shipping_cost_cop', 'INTEGER'],
];

export async function addOrderDeliveryDetails() {
  const existing = await query(`SELECT name FROM pragma_table_info('customer_orders')`);
  const names = new Set(existing.rows.map((r) => r.name));
  for (const [name, type] of COLUMNS) {
    if (names.has(name)) continue;
    await query(`ALTER TABLE customer_orders ADD COLUMN ${name} ${type}`);
    console.log(`[Migration] columna customer_orders.${name} añadida.`);
  }
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  import('dotenv/config').then(() =>
    addOrderDeliveryDetails().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); })
  );
}
