// Facturas de proveedor en la API de ingreso, de punta a punta con el MODELO
// SIMULADO (US$0) y una base real con todas las migraciones: XML de la DIAN y
// .zip sin IA, foto con IA (con caché y consumo), proveedor por NIT, factura
// en Finanzas por pagar, stock y costo sin IVA, duplicados y productos con
// presentaciones. Se mockea solo la autenticación y MercadoLibre.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { sembrar, migrarBaseTemporal } from '../../services/asistente/__tests__/escenario.js';
import { attachedDocument, facturaXml, zipDe } from '../../services/ingreso/__tests__/facturaDian.js';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-ingreso-factura-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.ASISTENTE_MODELO_FALSO = '1';

vi.mock('../../auth.js', () => ({
  authenticateToken: (req, _res, next) => { req.user = { id: 1, role: 'admin' }; next(); },
  requireRole: () => (_req, _res, next) => next(),
}));

const sincronizados = [];
vi.mock('../../services/mlStock.js', () => ({ scheduleStockSync: (ids) => sincronizados.push(...ids) }));

let app;
let query;

const foto = (n = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const uno = async (sql, args = []) => (await query(sql, args)).rows[0];
const consumos = async () => Number((await uno('SELECT COUNT(*) n FROM asistente_consumo')).n);

const leer = (cuerpo, tipo = 'application/xml') =>
  request(app).post('/api/ingreso/leer?tipo=factura').set('Content-Type', tipo).send(cuerpo);

/** Lo que manda el celular al guardar: la factura leída con lo que decidió la persona. */
function revisada(factura, decisiones) {
  return {
    ...factura,
    fuente: 'xml',
    lineas: factura.lineas.map((l, i) => ({ ...l, ...decisiones[i] })),
  };
}

beforeAll(async () => {
  migrarBaseTemporal(dbFile);
  ({ query } = await import('../../db.js'));
  await sembrar(query);
  await query(`INSERT INTO asistente_topes (id, empresa_usd, usuario_usd) VALUES (1, 5, 2)
               ON CONFLICT(id) DO UPDATE SET empresa_usd = 5, usuario_usd = 2`);
  await query(`INSERT INTO products (id, name, category, price, stock_quantity, cost, is_active)
               VALUES ('acc-filtros-v60', 'Filtros de papel V60 x100', 'accesorio', 32000, 5, 15000, 1),
                      ('acc-prensa-hario', 'Prensa francesa Hario 350 ml', 'accesorio', 98000, 0, NULL, 1)`);
  const { ingresoRouter } = await import('../ingreso.js');
  app = express();
  app.use(express.json());
  app.use('/api/ingreso', ingresoRouter);
}, 120_000);

describe('API de facturas de proveedor', () => {
  let leida;

  it('el XML de la factura electrónica se lee sin IA y sin gasto', async () => {
    const antes = await consumos();
    const r = await leer(facturaXml());
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ valido: true, fuente: 'xml', costoUsd: 0, yaRegistrada: null, proveedor: null });
    expect(r.body.data.factura).toMatchObject({
      proveedor: 'Tostadores Unidos del Huila S.A.S.', nit: '901234567-3', numero: 'SETP990001234', total: 486720,
    });
    expect(r.body.data.factura.lineas).toHaveLength(3);
    // Sin facturas anteriores: sugiere por parecido de nombre.
    expect(r.body.data.sugerencias.l1).toMatchObject({ anterior: null, candidatos: expect.arrayContaining(['acc-filtros-v60']) });
    expect(r.body.data.sugerencias.l2.candidatos).toContain('acc-prensa-hario');
    // La lista de productos dice cuáles se venden por presentaciones.
    expect(r.body.data.productos.find((p) => p.id === 'cafe-huila-500')).toMatchObject({ presentaciones: 1 });
    expect(await consumos()).toBe(antes);
    leida = r.body.data.factura;
  });

  it('también el AttachedDocument que llega por correo, suelto o en su .zip', async () => {
    const suelto = await leer(attachedDocument({ numero: 'SETP990009999' }), 'text/xml');
    expect(suelto.status).toBe(200);
    expect(suelto.body.data.factura.numero).toBe('SETP990009999');
    const zip = zipDe([{ nombre: 'ad.pdf', datos: 'pdf' }, { nombre: 'ad.xml', datos: attachedDocument() }]);
    const r = await leer(zip, 'application/zip');
    expect(r.status).toBe(200);
    expect(r.body.data.factura.lineas).toHaveLength(3);
  });

  it('un XML dañado o un .zip sin factura dan un mensaje claro', async () => {
    const malo = await leer('<Invoice><cbc:ID>FE-1');
    expect(malo.status).toBe(422);
    expect(malo.body.error).toMatch(/dañado|incompleto/);
    const sinXml = await leer(zipDe([{ nombre: 'factura.pdf', datos: 'x' }]), 'application/zip');
    expect(sinXml.status).toBe(422);
    expect(sinXml.body.error).toMatch(/XML/);
  });

  it('la foto se lee con IA, registra el consumo y la segunda vez sale de la caché', async () => {
    const antes = await consumos();
    const r1 = await leer(foto(1), 'image/jpeg');
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ valido: true, fuente: 'imagen', desdeCache: false });
    expect(r1.body.data.factura).toMatchObject({ proveedor: 'Distribuidora Cafetera del Sur S.A.S.', nit: '900123456-7' });
    expect(r1.body.data.factura.lineas[2].dudosa).toBe(true);
    expect(await consumos()).toBe(antes + 1);
    const fila = await uno(`SELECT conversacion_id FROM asistente_consumo ORDER BY id DESC LIMIT 1`);
    // Cuenta en el tope de fotos del día, igual que las fichas.
    expect(fila.conversacion_id).toMatch(/^ingreso:imagen:/);

    const r2 = await leer(foto(1), 'image/jpeg');
    expect(r2.body.data).toMatchObject({ desdeCache: true, costoUsd: 0 });
    expect(await consumos()).toBe(antes + 1);
    // La caché de facturas no se mezcla con la de fichas.
    expect(Number((await uno('SELECT COUNT(*) n FROM ingreso_facturas_analisis')).n)).toBe(1);
    expect(Number((await uno('SELECT COUNT(*) n FROM ingreso_analisis')).n)).toBe(0);
  });

  it('si la IA dice que no es una factura, no hay borrador', async () => {
    const { forzarRespuesta, lecturaDeEjemplo } = await import('../../services/ingreso/falso.js');
    forzarRespuesta({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify({ ...lecturaDeEjemplo('factura'), es_factura_valida: false, aviso: 'Es una cotización, no una factura.' }) }],
    });
    const r = await leer(foto(2), 'image/jpeg');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ valido: false, aviso: 'Es una cotización, no una factura.', factura: null });
  });

  it('texto o campos no sirven para una factura', async () => {
    const r = await request(app).post('/api/ingreso/leer?tipo=factura').send({ texto: 'factura de filtros' });
    expect(r.status).toBe(400);
  });

  it('guardar crea el proveedor, la factura por pagar y suma stock con costo sin IVA', async () => {
    const cuerpo = revisada(leida, [
      // 10 paquetes facturados que entran como 10 unidades.
      { destino: 'producto', productId: 'acc-filtros-v60', unidades: 10 },
      { destino: 'producto', productId: 'acc-prensa-hario', unidades: 4 },
      { destino: 'otro' },
    ]);
    const r = await request(app).post('/api/ingreso/factura').send(cuerpo);
    expect(r.status).toBe(201);
    expect(r.body.data).toMatchObject({
      numero: 'FC-00001', numeroProveedor: 'SETP990001234', total: 486720,
      proveedor: { nombre: 'Tostadores Unidos del Huila S.A.S.', nuevo: true },
    });

    const prov = await uno('SELECT * FROM product_suppliers WHERE id = ?', [r.body.data.proveedor.id]);
    expect(prov.tax_id).toBe('901234567-3');

    const fac = await uno('SELECT * FROM purchase_invoices WHERE id = ?', [r.body.data.id]);
    expect(fac).toMatchObject({
      state: 'confirmada', supplier_id: prov.id, supplier_invoice_number: 'SETP990001234',
      invoice_date: '2026-12-15', due_date: '2027-01-14', payment_term_days: 30,
      subtotal: 413000, tax_amount: 73720, total_amount: 486720, amount_paid: 0, amount_due: 486720,
    });
    expect(fac.notes).toMatch(/factura electrónica/);
    expect(fac.notes).toMatch(/CUFE: a1b2/);

    const lineas = (await query('SELECT * FROM purchase_invoice_lines WHERE purchase_invoice_id = ? ORDER BY id', [fac.id])).rows;
    expect(lineas.map((l) => l.product_id)).toEqual(['acc-filtros-v60', 'acc-prensa-hario', null]);
    expect(lineas[0]).toMatchObject({ quantity: 10, unit_price: 18000, tax_rate: 19, subtotal: 180000, total: 214200 });

    // Costo sin IVA: 180.000 / 10 y 208.000 / 4.
    expect(await uno(`SELECT stock_quantity, cost FROM products WHERE id = 'acc-filtros-v60'`)).toMatchObject({ stock_quantity: 15, cost: 18000 });
    expect(await uno(`SELECT stock_quantity, cost FROM products WHERE id = 'acc-prensa-hario'`)).toMatchObject({ stock_quantity: 4, cost: 52000 });

    const mov = await uno(`SELECT * FROM inventory_movements WHERE product_id = 'acc-filtros-v60' ORDER BY id DESC LIMIT 1`);
    expect(mov).toMatchObject({ movement_type: 'entrada', quantity: 10, quantity_before: 5, quantity_after: 15, reference: 'FC-00001' });
    expect(mov.reason).toBe('Factura de proveedor SETP990001234');

    const precio = await uno(`SELECT * FROM product_supplier_prices WHERE product_id = 'acc-prensa-hario'`);
    expect(precio).toMatchObject({ supplier_id: prov.id, cost_price: 52000, last_order_date: '2026-12-15' });

    expect(sincronizados).toEqual(expect.arrayContaining(['acc-filtros-v60', 'acc-prensa-hario']));
    const auditoria = await uno(`SELECT * FROM audit_logs WHERE entity_type = 'purchase_invoice' ORDER BY id DESC LIMIT 1`);
    expect(auditoria).toBeTruthy();
  });

  it('al volver a leer la misma factura avisa que ya está registrada y recuerda los productos', async () => {
    const r = await leer(facturaXml());
    expect(r.body.data.yaRegistrada).toMatchObject({ numero: 'FC-00001' });
    expect(r.body.data.proveedor).toMatchObject({ nombre: 'Tostadores Unidos del Huila S.A.S.' });
    expect(r.body.data.sugerencias.l1.anterior).toBe('acc-filtros-v60');
    expect(r.body.data.sugerencias.l2.anterior).toBe('acc-prensa-hario');
    expect(r.body.data.sugerencias.l3.anterior).toBeNull();
  });

  it('no la guarda dos veces: ni por número ni por CUFE', async () => {
    const cuerpo = revisada(leida, [
      { destino: 'producto', productId: 'acc-filtros-v60', unidades: 10 },
      { destino: 'otro' },
      { destino: 'otro' },
    ]);
    const r = await request(app).post('/api/ingreso/factura').send(cuerpo);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/FC-00001/);
    // Otro número pero el mismo CUFE: también es la misma factura.
    const r2 = await request(app).post('/api/ingreso/factura').send({ ...cuerpo, numero: 'OTRO-1' });
    expect(r2.status).toBe(409);
    expect(await uno(`SELECT stock_quantity FROM products WHERE id = 'acc-filtros-v60'`)).toMatchObject({ stock_quantity: 15 });
    expect(Number((await uno('SELECT COUNT(*) n FROM purchase_invoices')).n)).toBe(1);
  });

  it('otra factura del mismo proveedor lo reutiliza aunque el NIT venga sin guion ni puntos', async () => {
    const otra = await leer(facturaXml({ numero: 'SETP990001300', cufe: 'ffff0001', nit: '901234567', dv: '3' }));
    const cuerpo = revisada({ ...otra.body.data.factura, nit: '9012345673' }, [
      { destino: 'producto', productId: 'acc-filtros-v60', unidades: 20 },
      { destino: 'producto', productId: 'acc-filtros-v60', unidades: 0, cantidad: 0 },
      { destino: 'otro' },
    ]);
    // La segunda línea suma al mismo producto pero sin unidades: no es válida.
    const mal = await request(app).post('/api/ingreso/factura').send(cuerpo);
    expect(mal.status).toBe(422);

    cuerpo.lineas[1] = { ...cuerpo.lineas[1], cantidad: 4, unidades: 4 };
    const r = await request(app).post('/api/ingreso/factura').send(cuerpo);
    expect(r.status).toBe(201);
    expect(r.body.data.proveedor.nuevo).toBe(false);
    expect(Number((await uno('SELECT COUNT(*) n FROM product_suppliers')).n)).toBe(1);
    // Dos líneas al mismo producto: se suman y el costo es el promedio sin IVA (180.000 + 208.000) / 24.
    expect(r.body.data.productos).toEqual([expect.objectContaining({ id: 'acc-filtros-v60', unidades: 24, antes: 15, despues: 39, costo: 16167 })]);
    expect(await uno(`SELECT stock_quantity, cost FROM products WHERE id = 'acc-filtros-v60'`)).toMatchObject({ stock_quantity: 39, cost: 16167 });
    expect(Number((await uno(`SELECT COUNT(*) n FROM product_supplier_prices WHERE product_id = 'acc-filtros-v60'`)).n)).toBe(1);
  });

  it('un producto con presentaciones no se suma por aquí y no queda nada a medias', async () => {
    const otra = await leer(facturaXml({ numero: 'NUEVO-9', cufe: 'eeee0009', proveedor: 'Otro Proveedor S.A.S.', nit: '800111222', dv: '1' }));
    const cuerpo = revisada(otra.body.data.factura, [
      { destino: 'producto', productId: 'acc-prensa-hario', unidades: 4 },
      { destino: 'producto', productId: 'cafe-huila-500', unidades: 4 },
      { destino: 'otro' },
    ]);
    const r = await request(app).post('/api/ingreso/factura').send(cuerpo);
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/presentaciones/);
    expect(await uno(`SELECT stock_quantity FROM products WHERE id = 'acc-prensa-hario'`)).toMatchObject({ stock_quantity: 4 });
    expect(await uno(`SELECT COUNT(*) n FROM product_suppliers WHERE tax_id LIKE '800111222%'`)).toMatchObject({ n: 0 });
  });

  it('valida antes de tocar la base', async () => {
    const r = await request(app).post('/api/ingreso/factura').send({ proveedor: '', lineas: [] });
    expect(r.status).toBe(422);
    expect(r.body.errores.length).toBeGreaterThan(1);
  });

  it('lista los productos para elegir a cuál suma cada línea', async () => {
    const r = await request(app).get('/api/ingreso/factura/productos');
    expect(r.status).toBe(200);
    expect(r.body.data.find((p) => p.id === 'acc-filtros-v60')).toMatchObject({ stock: 39, presentaciones: 0, category: 'accesorio' });
  });

  it('Finanzas muestra el proveedor de la factura', async () => {
    const { financeRouter } = await import('../finance.js');
    const fin = express();
    fin.use(express.json());
    fin.use('/api/finance', financeRouter);
    const r = await request(fin).get('/api/finance/purchase-invoices');
    expect(r.status).toBe(200);
    expect(r.body.data[0]).toMatchObject({ supplier_name: 'Tostadores Unidos del Huila S.A.S.', state: 'confirmada' });
  });
});
