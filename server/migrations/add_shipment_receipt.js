// Migración: entrega y recibido de cada envío.
// - delivered_at: cuándo se detectó la entrega (transportadora o cierre manual).
// - delivery_email_sent_at: el correo de "entregado" ya salió. No se repite
//   aunque el estado del envío oscile entre "en tránsito" y "entregado".
// - receipt_status: respuesta del cliente. 'confirmed' (lo recibió) o
//   'not_received' (la transportadora lo da por entregado y no le llegó).
// - receipt_at / receipt_source / receipt_note: cuándo respondió, desde dónde
//   ('account' = Mi cuenta, 'email' = enlace del correo, 'admin' = lo registró
//   el equipo) y el comentario que dejó.
import { query } from '../db.js';

const COLUMNS = [
  ['delivered_at', 'TEXT'],
  ['delivery_email_sent_at', 'TEXT'],
  ['receipt_status', "TEXT CHECK (receipt_status IN ('confirmed','not_received'))"],
  ['receipt_at', 'TEXT'],
  ['receipt_source', "TEXT CHECK (receipt_source IN ('account','email','admin'))"],
  ['receipt_note', 'TEXT'],
];

export async function addShipmentReceipt() {
  const existing = await query(`SELECT name FROM pragma_table_info('shipments')`);
  const names = new Set(existing.rows.map((r) => r.name));
  for (const [name, type] of COLUMNS) {
    if (names.has(name)) continue;
    await query(`ALTER TABLE shipments ADD COLUMN ${name} ${type}`);
    console.log(`[Migration] columna shipments.${name} añadida.`);
  }

  // Envíos entregados antes de esta migración: la fecha más cercana que queda
  // es el último seguimiento (o la última actualización del registro).
  await query(
    `UPDATE shipments SET delivered_at = COALESCE(tracking_updated_at, updated_at, created_at)
     WHERE status = 'delivered' AND delivered_at IS NULL`
  );

  // Pestaña "Entregas" del panel y franja de custodia.
  await query(`CREATE INDEX IF NOT EXISTS idx_shipments_receipt ON shipments(status, receipt_status, delivered_at)`);
  // Búsqueda pública por número de guía (/rastrea-tu-envio).
  await query(`CREATE INDEX IF NOT EXISTS idx_shipments_guide_number ON shipments(guide_number)`);
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  import('dotenv/config').then(() =>
    addShipmentReceipt().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); })
  );
}
