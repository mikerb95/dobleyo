#!/usr/bin/env node
// Lectura de UNA ficha técnica con el MODELO REAL (app de ingreso, /admin/ingreso).
//
// GASTA API: unos US$0,01 a US$0,03 por ficha con la ANTHROPIC_API_KEY del
// .env de desarrollo. Se corre a mano y con permiso de Mike en ese momento.
// Nunca en CI ni en producción.
//
// Corre contra una base SQLite TEMPORAL (el registro de gasto y la caché se
// escriben ahí), nunca contra Turso. No crea productos.
//
//   node scripts/ingreso-prueba-real.mjs --si-gastar <archivo> [cafe|accesorio]
//
// <archivo>: foto (jpg, png, webp) o PDF de la ficha.

import 'dotenv/config';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, extname } from 'path';

const args = process.argv.slice(2).filter((a) => a !== '--si-gastar');
if (!process.argv.includes('--si-gastar')) {
  console.error('Este script gasta API real. Córralo con --si-gastar y solo con permiso de Mike.');
  process.exit(1);
}
if (!process.env.ANTHROPIC_API_KEY) {
  console.error('Falta ANTHROPIC_API_KEY en el .env de desarrollo.');
  process.exit(1);
}
const [archivo, tipo = 'cafe'] = args;
const TIPOS_ARCHIVO = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.pdf': 'application/pdf' };
const contentType = TIPOS_ARCHIVO[extname(archivo || '').toLowerCase()];
if (!archivo || !contentType || !['cafe', 'accesorio'].includes(tipo)) {
  console.error('Uso: node scripts/ingreso-prueba-real.mjs --si-gastar <foto o PDF> [cafe|accesorio]');
  process.exit(1);
}

// Base temporal. Se fija ANTES de importar db.js.
const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-ingreso-real-')), 'prueba.db');
Object.assign(process.env, {
  TURSO_DATABASE_URL: `file:${dbFile}`,
  TURSO_AUTH_TOKEN: '',
  ASISTENTE_MODELO_FALSO: '',
  NODE_ENV: 'development',
});

const { migrarBaseTemporal, sembrar } = await import('../server/services/asistente/__tests__/escenario.js');
migrarBaseTemporal(dbFile);
const { query } = await import('../server/db.js');
await sembrar(query);
await query(`INSERT INTO asistente_topes (id, empresa_usd, usuario_usd) VALUES (1, 1, 1)
             ON CONFLICT(id) DO UPDATE SET empresa_usd = 1, usuario_usd = 1`);

const { leerFicha } = await import('../server/services/ingreso/lector.js');
const { validarProducto } = await import('../server/services/ingreso/normalizar.js');

const inicio = Date.now();
const r = await leerFicha({ usuarioId: 1, tipo, entrada: { contentType, buffer: readFileSync(archivo) } });
const segundos = ((Date.now() - inicio) / 1000).toFixed(1);

const consumo = await query('SELECT modelo, tokens_entrada, tokens_salida, costo_usd FROM asistente_consumo');
console.log(JSON.stringify({ segundos, valido: r.valido, aviso: r.aviso, dudosos: r.dudosos, fuente: r.fuente, costoUsd: r.costoUsd, borrador: r.borrador }, null, 2));
console.log('Consumo registrado:', consumo.rows);

// Con precio y unidades de ejemplo, ¿pasaría la validación al guardar?
const { errores } = validarProducto({ ...r.borrador, category: tipo, price: 52000, stock_quantity: 10 });
console.log('Errores al validar con precio y stock de ejemplo:', errores);
process.exit(0);
