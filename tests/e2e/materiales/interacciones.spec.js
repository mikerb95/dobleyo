// Material Management: cada botón, filtro y aviso, en escritorio, tableta y
// celular. Los errores de red y del servidor se simulan con page.route; la
// base es la SQLite temporal de las pruebas del asistente (nunca Turso).
//
//   npm run test:e2e:materiales

import { test, expect } from '@playwright/test';
import {
  db, fila, captura, prepararSesion, sembrarLote, sinDesborde, elegirOpcion, cambiaAlPasar,
} from './ayudas.js';

test.beforeEach(async ({ context }) => { await prepararSesion(context); });

const esperar = (ms) => new Promise((r) => setTimeout(r, ms));
const ruta = (pathname, pred = () => true) => (url) => url.pathname === pathname && pred(url);
const VACIO_GRANEL = 'No hay café a granel con estos filtros.';

test('Existencias: filtros, respuestas fuera de orden, Actualizar y pestañas', async ({ page }, info) => {
  const lotId = await sembrarLote(page);
  await page.goto('/admin/inventario');
  const tabla = page.locator('#bGranel');
  const estado = page.locator('#fGranel select[name="state"]');
  const zona = page.locator('#fZone');
  const buscar = page.locator('#fGranel input[name="q"]');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(1);

  // Filtro por estado: el lote es verde.
  await estado.selectOption('roasted');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(0);
  await estado.selectOption('green');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(1);
  await estado.selectOption('');

  // Filtro por zona: el lote está en la Sección A.
  await elegirOpcion(zona, 'Sección B · Café verde');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(0);
  await elegirOpcion(zona, 'Sección A · Café verde');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(1);
  await zona.selectOption('');

  // Búsqueda (espera 300 ms al dejar de escribir).
  await buscar.fill(lotId);
  await expect(tabla.locator('tr')).toHaveCount(1);
  await expect(page.locator('#ftGranelLabel')).toHaveText('Total · 1 lote');

  // Respuesta vieja que llega tarde: no pisa la búsqueda nueva.
  await page.route(ruta('/api/materials/stock/bulk', (u) => u.searchParams.get('q') === 'COL'), async (r) => {
    await esperar(1500);
    await r.continue().catch(() => {});
  });
  await buscar.fill('COL');
  await esperar(450);
  await buscar.fill('zzz-sin-resultado');
  await expect(tabla).toContainText(VACIO_GRANEL);
  await esperar(1600);
  await expect(tabla).toContainText(VACIO_GRANEL);
  await expect(page.locator('table:has(#bGranel)')).not.toHaveAttribute('aria-busy', 'true');
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await buscar.fill('');
  await expect(tabla.getByRole('row').filter({ hasText: lotId })).toHaveCount(1);

  // Actualizar: se bloquea mientras carga y deja la hora.
  const actualizar = page.locator('#mmRefresh');
  await page.route(ruta('/api/materials/overview'), async (r) => { await esperar(700); await r.continue().catch(() => {}); });
  await actualizar.click();
  await expect(actualizar).toBeDisabled();
  await expect(actualizar).toHaveText('Actualizando…');
  await expect(page.locator('#mmStamp')).toHaveText(/^Actualizado a las /);
  await expect(actualizar).toBeEnabled();
  await expect(actualizar).toHaveText('Actualizar');
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  // Pestañas con teclado, con el # de la URL y desde un enlace directo.
  await page.locator('button[data-view="insumos"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('section[data-panel="insumos"]')).toBeVisible();
  await expect(page.locator('section[data-panel="granel"]')).toBeHidden();
  await expect(page.locator('button[data-view="insumos"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/#insumos$/);
  await page.evaluate(() => { location.hash = '#proceso'; });
  await expect(page.locator('section[data-panel="proceso"]')).toBeVisible();
  await expect(page.locator('button[data-view="proceso"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#bRoaster').getByRole('row').filter({ hasText: lotId })).toHaveCount(1);
  await sinDesborde(page);

  await page.goto('/admin/inventario#productos');
  await expect(page.locator('section[data-panel="productos"]')).toBeVisible();
  await page.locator('#fProductos select[name="show"]').selectOption('hidden');
  await expect(page.locator('#bProductos')).not.toContainText('Café Huila 500 g');
  await page.locator('#fProductos select[name="show"]').selectOption('all');
  const huila = page.locator('#bProductos tr').filter({ hasText: 'Café Huila 500 g' }).first();
  await expect(huila).toBeVisible();
  await sinDesborde(page);
  await captura(page, 'i1-productos', info);

  // "Editar" abre Productos ya filtrado por ese producto.
  await huila.getByRole('link', { name: 'Editar' }).click();
  await expect(page).toHaveURL(/\/admin\/productos\?buscar=/);
  await expect(page.locator('#searchInput')).toHaveValue('Café Huila 500 g');
});

test('Existencias: sin conexión avisa en español y se recupera con Actualizar', async ({ page }) => {
  const lotId = await sembrarLote(page);
  await page.route((u) => u.pathname.startsWith('/api/materials/'), (r) => r.abort('internetdisconnected'));
  await page.goto('/admin/inventario');
  await expect(page.locator('#bGranel')).toContainText('No hay conexión con el servidor. Revise la red e intente de nuevo.');
  await expect(page.locator('#kGreenSub')).toHaveText('No se pudo cargar el resumen');
  await page.locator('#mmRefresh').click();
  await expect(page.locator('#mmStamp')).toHaveText('No se pudo actualizar todo');

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.locator('#mmRefresh').click();
  await expect(page.locator('#mmStamp')).toHaveText(/^Actualizado a las /);
  await expect(page.locator('#bGranel').getByRole('row').filter({ hasText: lotId })).toHaveCount(1);
  await sinDesborde(page);
});

test('Movimientos: paginación, filtros en la URL, fechas y Limpiar', async ({ page }, info) => {
  // 55 entradas de un producto propio de esta prueba: más de una página (50).
  const productId = `e2e-mov-${info.project.name}`;
  const nombre = `Producto paginado ${info.project.name}`;
  await db.execute({ sql: 'DELETE FROM inventory_movements WHERE product_id = ?', args: [productId] });
  await db.execute({
    sql: `INSERT OR REPLACE INTO products (id, name, category, price, stock_quantity, stock_reserved, is_active)
          VALUES (?, ?, 'accesorio', 10000, 55, 0, 0)`,
    args: [productId, nombre],
  });
  for (let i = 0; i < 55; i++) {
    await db.execute({
      sql: `INSERT INTO inventory_movements (product_id, movement_type, quantity, quantity_before, quantity_after, reason, user_id)
            VALUES (?, 'entrada', 1, ?, ?, 'Compra de prueba', 1)`,
      args: [productId, i, i + 1],
    });
  }

  await page.goto(`/admin/movimientos?q=${encodeURIComponent(nombre)}`);
  const info2 = page.locator('#pagerInfo');
  const anterior = page.getByRole('button', { name: 'Anterior' });
  const siguiente = page.getByRole('button', { name: 'Siguiente' });
  await expect(info2).toHaveText('1 a 50 de 55 movimientos');
  await expect(anterior).toBeDisabled();
  await expect(page.locator('#bMov tr')).toHaveCount(50);

  // Doble clic rápido: avanza una sola página.
  await siguiente.dblclick();
  await expect(info2).toHaveText('51 a 55 de 55 movimientos');
  await expect(siguiente).toBeDisabled();
  await expect(page).toHaveURL(/offset=50/);
  await anterior.click();
  await expect(info2).toHaveText('1 a 50 de 55 movimientos');

  // Los selectores filtran solos y quedan en la URL.
  await page.locator('#fMov select[name="kind"]').selectOption('baja');
  await expect(page).toHaveURL(/kind=baja/);
  await expect(page.locator('#bMov')).toContainText('No hay movimientos con estos filtros.');
  await page.locator('#fMov select[name="kind"]').selectOption('entrada');
  await expect(info2).toHaveText('1 a 50 de 55 movimientos');

  // Rango de fechas al revés: aviso junto a las fechas y no consulta.
  const desde = page.locator('#fMov input[name="from"]');
  const hasta = page.locator('#fMov input[name="to"]');
  await desde.fill('2026-12-20');
  await hasta.fill('2026-12-10');
  await hasta.dispatchEvent('change');
  await expect(page.locator('#fDateErr')).toHaveText('La fecha "Desde" es posterior a "Hasta". Corrija el rango.');
  await expect(hasta).toHaveAttribute('aria-invalid', 'true');
  await sinDesborde(page);
  await captura(page, 'i2-fechas', info);

  // Limpiar deja todo como al entrar.
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await expect(page.locator('#fDateErr')).toBeHidden();
  await expect(hasta).not.toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#fMov input[name="q"]')).toHaveValue('');
  await expect(page).toHaveURL(/\/admin\/movimientos$/);

  // Buscar mientras se escribe, sin oprimir Filtrar.
  await page.locator('#fMov input[name="q"]').fill(nombre);
  await expect(info2).toHaveText('1 a 50 de 55 movimientos');

  await page.locator('#mmRefresh').click();
  await expect(page.locator('#mmStamp')).toHaveText(/^Actualizado a las /);
});

test('Traslados: Todo, bultos, error del servidor, Limpiar y estado después de registrar', async ({ page }, info) => {
  const lotId = await sembrarLote(page);
  await page.goto(`/admin/traslados?lote=${encodeURIComponent(lotId)}&desde=GREEN-A-01&estado=green`);
  const kilos = page.getByLabel('Kilos a trasladar');
  const bultos = page.getByLabel(/^Bultos que se mueven/);
  const registrar = page.getByRole('button', { name: 'Registrar traslado' });
  await expect(page.locator('#trQtyHint')).toHaveText('Hay 80 kg en GREEN-A-01.');

  // "Todo" llena los kilos disponibles.
  await page.getByRole('button', { name: 'Todo' }).click();
  await expect(kilos).toHaveValue('80');

  // Más kilos de los que hay y bultos que no existen: los dos errores a la vez.
  await kilos.fill('81');
  await bultos.fill('3');
  await elegirOpcion(page.getByLabel('Hacia dónde'), 'GREEN-B-02');
  await registrar.click();
  await expect(page.getByText('No puede trasladar más de 80 kg.')).toBeVisible();
  await expect(page.getByText('En GREEN-A-01 no hay bultos registrados; deje el campo vacío.')).toBeVisible();
  await expect(kilos).toBeFocused();
  await captura(page, 'i3-traslado-errores', info);

  // Limpiar borra los errores.
  await page.getByRole('button', { name: 'Limpiar' }).click();
  await expect(page.locator('#trQtyErr')).toBeHidden();
  await expect(page.locator('#trBagsErr')).toBeHidden();

  // Error del servidor: se muestra su mensaje y el botón vuelve a estar listo.
  await elegirOpcion(page.getByLabel('Qué se mueve y desde dónde'), `${lotId} · Verde · GREEN-A-01`);
  await elegirOpcion(page.getByLabel('Hacia dónde'), 'GREEN-B-02');
  await kilos.fill('10');
  await page.route(ruta('/api/storage/transfers'), async (r) => {
    await esperar(400);
    await r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ success: false, error: 'La ubicación GREEN-B-02 no tiene capacidad.' }) });
  });
  await registrar.click();
  await expect(page.getByRole('button', { name: 'Registrando…' })).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('No se registró el traslado. La ubicación GREEN-B-02 no tiene capacidad.');
  await expect(registrar).toBeEnabled();
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  // El reintento sí registra, una sola vez.
  await registrar.click();
  await expect(page.getByText('Traslado registrado.')).toBeVisible();
  const n = await fila(`SELECT COUNT(*) AS n FROM storage_movements WHERE lot_id = ? AND movement_type = 'transfer'`, [lotId]);
  expect(Number(n.n)).toBe(1);

  // Después de registrar no quedan datos del lote anterior.
  await expect(page.getByLabel('Qué se mueve y desde dónde')).toHaveValue('');
  await expect(page.getByLabel('Hacia dónde')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Todo' })).toBeDisabled();
  await expect(page.locator('#trQtyHint')).not.toContainText('Hay ');
  await sinDesborde(page);
});

test('Pérdidas y averías: insumo, Corregir, sin conexión y reintento sin duplicar', async ({ page }, info) => {
  const sku = `E2E-BOL-${info.project.name}`;
  await db.execute({ sql: 'DELETE FROM packaging_supplies WHERE sku = ?', args: [sku] });
  await db.execute({
    sql: `INSERT INTO packaging_supplies (sku, name, type, size_label, stock_units, stock_min, is_active)
          VALUES (?, ?, 'bolsa', '250g', 30, 5, 1)`,
    args: [sku, `Bolsa de prueba ${info.project.name}`],
  });
  const { id: supplyId } = await fila('SELECT id FROM packaging_supplies WHERE sku = ?', [sku]);

  // Desde Existencias > Insumos, el botón Baja llega con el insumo elegido.
  await page.goto('/admin/inventario#insumos');
  await page.locator('#bInsumos tr').filter({ hasText: sku }).getByRole('link', { name: 'Baja' }).click();
  await expect(page.getByRole('button', { name: 'Insumo de empaque' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByLabel('Insumo', { exact: true })).toHaveValue(String(supplyId));
  await expect(page.locator('#woQtyHint')).toHaveText('Hay 30 unidades.');

  const cantidad = page.getByLabel('Unidades que se pierden');
  await cantidad.fill('4');
  await page.getByLabel('Motivo').selectOption({ label: 'Vencido' });
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.locator('#woConfirm')).toContainText('26 unidades');

  // Corregir vuelve al formulario con los datos puestos.
  await page.getByRole('button', { name: 'Corregir' }).click();
  await expect(page.locator('#woConfirm')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Revisar baja' })).toBeVisible();
  await expect(cantidad).toHaveValue('4');
  await expect(cantidad).toBeFocused();
  await cantidad.fill('3');
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await expect(page.locator('#woConfirm')).toContainText('27 unidades');

  // Sin conexión al confirmar: aviso en español y el formulario intacto.
  await page.route(ruta('/api/materials/write-offs'), (r) => r.abort('internetdisconnected'));
  await page.getByRole('button', { name: 'Confirmar baja' }).click();
  await expect(page.getByRole('alert')).toContainText('No se registró la baja. No hay conexión con el servidor. Revise la red e intente de nuevo.');
  await expect(cantidad).toHaveValue('3');
  await captura(page, 'i4-baja-sin-red', info);
  await page.unrouteAll({ behavior: 'ignoreErrors' });

  // Reintento: una sola baja y el insumo queda en 27.
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  await page.getByRole('button', { name: 'Confirmar baja' }).click();
  await expect(page.getByText('Baja registrada.')).toBeVisible();
  const s = await fila('SELECT stock_units FROM packaging_supplies WHERE id = ?', [supplyId]);
  expect(Number(s.stock_units)).toBe(27);
  const n = await fila(`SELECT COUNT(*) AS n FROM packaging_supply_movements WHERE supply_id = ? AND source_table = 'material_writeoff'`, [supplyId]);
  expect(Number(n.n)).toBe(1);
  await expect(page.locator('#bRecent')).toContainText(`Bolsa de prueba ${info.project.name}`);

  // Cambiar de material limpia el formulario y el aviso.
  await page.getByRole('button', { name: 'Café a granel' }).click();
  await expect(page.getByText('Baja registrada.')).toBeHidden();
  await expect(page.getByLabel('Kilos que se pierden')).toHaveValue('');
  await sinDesborde(page);
});

test('Hover: botones, pestañas, enlaces y filas cambian al pasar el mouse', async ({ page }, info) => {
  test.skip(info.project.name !== 'escritorio', 'El hover es de mouse; en táctil no aplica.');
  const lotId = await sembrarLote(page);

  await page.goto('/admin/inventario');
  const filaLote = page.locator('#bGranel tr').filter({ hasText: lotId });
  await expect(filaLote).toHaveCount(1);
  const casos = [
    ['Actualizar', page.locator('#mmRefresh')],
    ['Trasladar (cabecera)', page.locator('.page-header-actions a', { hasText: 'Trasladar' })],
    ['Pestaña sin elegir', page.locator('button[data-view="proceso"]')],
    ['Fila de la tabla', filaLote],
    ['Enlace del lote', filaLote.locator('a.mm-link')],
    ['Baja de la fila', filaLote.getByRole('link', { name: 'Baja' })],
  ];
  for (const [nombre, loc] of casos) expect(await cambiaAlPasar(page, loc), nombre).toBe(true);

  await page.goto('/admin/movimientos');
  await expect(page.locator('#bMov tr').first()).not.toContainText('Cargando');
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Filtrar' })), 'Filtrar').toBe(true);
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Limpiar' })), 'Limpiar').toBe(true);
  // Un botón deshabilitado no reacciona.
  await expect(page.getByRole('button', { name: 'Anterior' })).toBeDisabled();
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Anterior' })), 'Anterior deshabilitado').toBe(false);

  await page.goto('/admin/traslados');
  expect(await cambiaAlPasar(page, page.getByRole('link', { name: 'Ver todos en Movimientos' })), 'Ver todos').toBe(true);
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Registrar traslado' })), 'Registrar traslado').toBe(true);

  await page.goto(`/admin/perdidas?material=bulk&lote=${encodeURIComponent(lotId)}&desde=GREEN-A-01&estado=green`);
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Producto de tienda' })), 'Pestaña de material').toBe(true);
  await page.getByLabel('Kilos que se pierden').fill('1');
  await page.getByLabel('Motivo').selectOption({ label: 'Merma' });
  await page.getByRole('button', { name: 'Revisar baja' }).click();
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Confirmar baja' })), 'Confirmar baja').toBe(true);
  expect(await cambiaAlPasar(page, page.getByRole('button', { name: 'Corregir' })), 'Corregir').toBe(true);
});
