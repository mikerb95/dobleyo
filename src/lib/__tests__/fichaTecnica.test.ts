// Las páginas públicas leen variedad, puntaje y descripción en inglés del
// producto solo si la migración de la app de ingreso ya corrió. Base SQLite
// temporal: nunca la de producción.

import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-ficha-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';

let query: (sql: string, args?: unknown[]) => Promise<{ rows: any[] }>;
let tieneFichaTecnica: () => Promise<boolean>;
let sqlFichaTecnica: (conFicha: boolean) => { puntaje: string; variedad: string; descripcionEn: string };

beforeAll(async () => {
  ({ query } = await import('../../../server/db.js'));
  ({ tieneFichaTecnica, sqlFichaTecnica } = await import('../products.server.ts'));
  await query(`CREATE TABLE products (id TEXT PRIMARY KEY, name TEXT, is_active INTEGER DEFAULT 1)`);
  await query(`CREATE TABLE lots (id INTEGER PRIMARY KEY, product_id TEXT, score REAL, variety TEXT, created_at TEXT)`);
  await query(`INSERT INTO products (id, name) VALUES ('p1', 'Geisha')`);
});

const fila = async (conFicha: boolean) => {
  const f = sqlFichaTecnica(conFicha);
  const { rows } = await query(
    `SELECT ${f.puntaje} AS sca_score, ${f.variedad} AS variety, ${f.descripcionEn} AS description_en FROM products p WHERE p.id = 'p1'`
  );
  return rows[0];
};

describe('ficha técnica en las páginas públicas', () => {
  it('sin las columnas nuevas, consulta como antes (solo lotes) y no falla', async () => {
    expect(await tieneFichaTecnica()).toBe(false);
    expect(await fila(false)).toMatchObject({ sca_score: null, variety: null, description_en: null });
  });

  it('con las columnas, usa las del producto si el lote no trae el dato', async () => {
    await query('ALTER TABLE products ADD COLUMN variety TEXT');
    await query('ALTER TABLE products ADD COLUMN sca_score REAL');
    await query('ALTER TABLE products ADD COLUMN description_en TEXT');
    await query(`UPDATE products SET variety = 'Geisha', sca_score = 88, description_en = 'From intake.' WHERE id = 'p1'`);
    expect(await tieneFichaTecnica()).toBe(true);
    expect(await fila(true)).toMatchObject({ sca_score: 88, variety: 'Geisha', description_en: 'From intake.' });

    // El lote manda cuando trae el dato.
    await query(`INSERT INTO lots (product_id, score, variety, created_at) VALUES ('p1', 86.5, 'Sidra', '2026-12-01')`);
    expect(await fila(true)).toMatchObject({ sca_score: 86.5, variety: 'Sidra' });
  });
});
