// Migración: idioma de los correos del boletín y de las suscripciones.
// - newsletter_subscribers.lang: el del sitio donde se inscribió. Decide el
//   idioma de la bienvenida y de su enlace de baja.
// - subscriptions.lang: el del sitio donde se creó. Decide el idioma de los
//   correos de cobro fallido y cancelación, y el de cada pedido que genera.
// NULL = español (los registros anteriores a estas columnas). Los correos de
// cuenta no necesitan columna: usan user_preferences.language.
import { query } from '../db.js';

async function addLangColumn(table) {
  const existing = await query(`SELECT name FROM pragma_table_info('${table}')`);
  if (!existing.rows.length) return; // tabla sin crear: su migración la trae
  if (existing.rows.some((r) => r.name === 'lang')) return;
  await query(`ALTER TABLE ${table} ADD COLUMN lang TEXT`);
  console.log(`[Migration] columna ${table}.lang añadida.`);
}

export async function addEmailLang() {
  await addLangColumn('newsletter_subscribers');
  await addLangColumn('subscriptions');
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  import('dotenv/config').then(() =>
    addEmailLang().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); })
  );
}
