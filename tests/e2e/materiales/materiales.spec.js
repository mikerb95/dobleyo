// Material Management en escritorio y en un celular simulado, con la base
// SQLite temporal de las pruebas del asistente (nunca Turso). La sesión se
// arma firmando el mismo JWT que emite el login.
//
// Cada prueba siembra su propio lote por la API real (inventario inicial y
// envío a tostión), así las dos vistas no dependen una de la otra.
//
// Con CAPTURAS=<carpeta> guarda una captura de cada pantalla para revisarlas.

import { test, expect } from '@playwright/test';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { createClient } from '@libsql/client';
import { DB_E2E, JWT_E2E } from '../asistente/entorno.js';

const db = createClient({ url: `file:${DB_E2E}` });
const fila = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];

async function captura(page, nombre, info) {
  if (process.env.CAPTURAS) {
    await page.screenshot({ path: join(process.env.CAPTURAS, `materiales-${info.project.name}-${nombre}.png`), fullPage: true });
  }
}

const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

test.beforeEach(async ({ context }) => {
  const token = jwt.sign({ id: 1, role: 'admin' }, JWT_E2E, { expiresIn: '15m' });
  await context.addCookies([{ name: 'auth_token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await context.addInitScript(`document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = 'astro-dev-toolbar{display:none!important}';
    document.head.append(st);
  });`);
});

/** Lote verde de 120 kg en GREEN-A-01, con 40 kg enviados a la tostadora. */
async function sembrarLote(page) {
  const res = await page.request.post('/api/coffee/opening-stock', {
    data: {
      stage: 'green', farm: 'finca-rosa', variety: 'CAT', process: 'HUM', climate: 'TEMP',
      kg: 120, location: 'GREEN-A-01', storageDate: hoy,
    },
  });
  expect(res.status()).toBe(201);
  const { lotId } = await res.json();
  const envio = await page.request.post('/api/coffee/send-roasting', { data: { lotId, quantitySent: 40 } });
  expect(envio.status()).toBe(201);
  return lotId;
}

/**
 * En el celular nada se sale del ancho de la pantalla: las tablas se desplazan
 * dentro de su contenedor. Chrome ensancha la página entera (y achica la letra)
 * si algo, aunque sea un texto oculto para lectores de pantalla, escapa del
 * recorte de la tabla.
 */
async function sinDesborde(page, info) {
  if (info.project.name !== 'celular') return;
  const ancho = await page.evaluate(() => ({ vw: window.innerWidth, doc: document.documentElement.scrollWidth }));
  expect(ancho).toEqual({ vw: 412, doc: 412 });
}

async function elegirOpcion(select, texto) {
  const value = await select.locator('option', { hasText: texto }).first().getAttribute('value');
  expect(value, `opción "${texto}"`).toBeTruthy();
  await select.selectOption(value);
}

test('Existencias: café a granel, en proceso, productos e insumos', async ({ page }, info) => {
  const lotId = await sembrarLote(page);
  await page.goto('/admin/inventario');

  await expect(page.getByRole('heading', { level: 1, name: 'Existencias' })).toBeVisible();
  const filaLote = page.getByRole('row').filter({ hasText: lotId });
  await expect(filaLote).toHaveCount(1);
  await expect(filaLote).toContainText('GREEN-A-01');
  await expect(filaLote).toContainText('80');
  await expect(filaLote).toContainText('Finca Rosa');
  await expect(page.getByText('En tostión', { exact: true })).toBeVisible();
  await sinDesborde(page, info);
  await captura(page, '1-granel', info);

  await page.getByRole('button', { name: /En proceso/ }).click();
  await expect(page).toHaveURL(/#proceso$/);
  const enTostadora = page.getByRole('row').filter({ hasText: lotId });
  await expect(enTostadora).toContainText('40');
  await expect(enTostadora).toContainText('GREEN-A-01');
  await sinDesborde(page, info);
  await captura(page, '2-proceso', info);

  await page.getByRole('button', { name: 'Productos de tienda' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Café Huila 500 g' }).first()).toBeVisible();
  await sinDesborde(page, info);
  await captura(page, '3-productos', info);

  await page.getByRole('button', { name: 'Insumos de empaque' }).click();
  await expect(page.locator('#bInsumos tr').first()).not.toContainText('Cargando');
  await captura(page, '4-insumos', info);

  // El menú muestra el grupo nuevo en el mismo lugar y marca la página.
  if (info.project.name === 'escritorio') {
    const nav = page.getByRole('navigation', { name: 'Navegación del panel' });
    await expect(nav.getByText('Material Management')).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Existencias' })).toHaveAttribute('aria-current', 'page');
  }
});

test('Traslado entre ubicaciones y su rastro en Movimientos', async ({ page }, info) => {
  const lotId = await sembrarLote(page);
  await page.goto(`/admin/traslados?lote=${encodeURIComponent(lotId)}&desde=GREEN-A-01&estado=green`);

  await expect(page.getByRole('heading', { level: 1, name: 'Traslados' })).toBeVisible();
  const origen = page.getByLabel('Qué se mueve y desde dónde');
  await expect(origen.locator('option:checked')).toContainText(`${lotId} · Verde · GREEN-A-01`);

  // Sin destino ni cantidad: los errores quedan junto a cada campo.
  await page.getByRole('button', { name: 'Registrar traslado' }).click();
  await expect(page.getByText('Elija la ubicación de destino.')).toBeVisible();
  await expect(page.getByText('Escriba cuántos kilos se trasladan.')).toBeVisible();

  await elegirOpcion(page.getByLabel('Hacia dónde'), 'GREEN-B-01');
  await page.getByLabel('Kilos a trasladar').fill('30');
  await captura(page, '5-traslado', info);
  await page.getByRole('button', { name: 'Registrar traslado' }).click();
  await expect(page.getByText('Traslado registrado.')).toBeVisible();

  const q = await fila(
    `SELECT SUM(CASE WHEN l.code = 'GREEN-A-01' THEN q.qty_kg END) AS a,
            SUM(CASE WHEN l.code = 'GREEN-B-01' THEN q.qty_kg END) AS b
       FROM storage_quants q JOIN storage_locations l ON l.id = q.location_id
      WHERE q.lot_id = ? AND q.stock_state = 'green'`, [lotId]);
  expect([Number(q.a), Number(q.b)]).toEqual([50, 30]);

  await expect(page.getByRole('row').filter({ hasText: lotId }).first()).toContainText('GREEN-B-01');

  await page.goto(`/admin/movimientos?q=${encodeURIComponent(lotId)}`);
  await expect(page.getByRole('heading', { level: 1, name: 'Movimientos' })).toBeVisible();
  // Entrada del inventario inicial, salida a la tostadora y el traslado.
  await expect(page.locator('#bMov tr')).toHaveCount(3);
  await expect(page.locator('#bMov')).toContainText('Envío a tostión');
  await sinDesborde(page, info);
  await captura(page, '6-movimientos', info);
});

test('Pérdidas y averías: café a granel y producto con presentaciones', async ({ page }, info) => {
  const lotId = await sembrarLote(page);
  const productId = `e2e-prensa-${info.project.name}`;
  await db.execute({
    sql: `INSERT OR REPLACE INTO products (id, name, category, price, stock_quantity, stock_reserved, is_active)
          VALUES (?, ?, 'cafe', 42000, 0, 0, 1)`,
    args: [productId, `Café de prueba ${info.project.name}`],
  });
  await db.execute({ sql: 'DELETE FROM product_variants WHERE product_id = ?', args: [productId] });
  await db.execute({
    sql: `INSERT INTO product_variants (product_id, size_label, grind_label, price_cop, stock_quantity, is_active)
          VALUES (?, '250 g', 'Molido', 42000, 6, 1)`,
    args: [productId],
  });

  // Desde Existencias, el botón "Baja" de la fila llega con el lote elegido.
  await page.goto('/admin/inventario');
  await page.getByRole('row').filter({ hasText: lotId }).getByRole('link', { name: 'Baja' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pérdidas y averías' })).toBeVisible();
  await expect(page.getByLabel('Lote y ubicación').locator('option:checked')).toContainText(lotId);

  await page.getByLabel('Kilos que se pierden').fill('2.5');
  await page.getByLabel('Motivo').selectOption({ label: 'Daño o avería' });
  await page.getByLabel(/^Nota/).fill('Saco roto');
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.getByText('Revise la baja antes de confirmarla.')).toBeVisible();
  await captura(page, '7-baja-revision', info);
  await page.getByRole('button', { name: 'Confirmar baja' }).click();
  await expect(page.getByText('Baja registrada.')).toBeVisible();

  const mv = await fila(
    `SELECT movement_type, reason_code, qty_kg, notes FROM storage_movements
      WHERE lot_id = ? ORDER BY id DESC LIMIT 1`, [lotId]);
  expect(mv).toMatchObject({ movement_type: 'issue', reason_code: 'writeoff:damage', qty_kg: 2.5, notes: 'Saco roto' });

  // Producto con presentaciones: "Otro" exige nota; los errores van al campo.
  await page.getByRole('button', { name: 'Producto de tienda' }).click();
  await elegirOpcion(page.getByLabel('Producto'), `Café de prueba ${info.project.name}`);
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.getByText('Elija la presentación.')).toBeVisible();
  await expect(page.getByText('La cantidad debe ser mayor que cero.')).toBeVisible();
  await expect(page.getByText('Elija el motivo de la baja.')).toBeVisible();

  await elegirOpcion(page.getByLabel('Presentación'), '250 g · Molido');
  await page.getByLabel('Unidades que se pierden').fill('2');
  await page.getByLabel('Motivo').selectOption({ label: 'Otro' });
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.getByText(/describa qué pasó/)).toBeVisible();
  await page.getByLabel(/^Nota/).fill('Bolsas abiertas en la bodega');
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.getByText('La tienda y MercadoLibre')).toBeVisible();
  await page.getByRole('button', { name: 'Confirmar baja' }).click();
  await expect(page.getByText('Baja registrada.')).toBeVisible();
  await sinDesborde(page, info);
  await captura(page, '8-baja-producto', info);

  const v = await fila('SELECT stock_quantity FROM product_variants WHERE product_id = ?', [productId]);
  expect(Number(v.stock_quantity)).toBe(4);
  const im = await fila(
    `SELECT movement_type, reference, reason FROM inventory_movements WHERE product_id = ? ORDER BY id DESC LIMIT 1`, [productId]);
  expect(im).toMatchObject({ movement_type: 'merma', reference: 'BAJA:other', reason: 'Otro' });

  // Las dos bajas aparecen en "Bajas recientes".
  const recientes = page.locator('#bRecent');
  await expect(recientes).toContainText(lotId);
  await expect(recientes).toContainText(`Café de prueba ${info.project.name}`);
});
