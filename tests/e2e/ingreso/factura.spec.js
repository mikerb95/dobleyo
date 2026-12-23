// Facturas de proveedor en la app de ingreso, en un celular simulado y con el
// MODELO SIMULADO (US$0): XML de la factura electrónica sin IA, línea a un
// producto que ya existe, producto nuevo creado desde una línea, registro en
// Finanzas e inventario, factura repetida y foto leída por la IA.
//
// Con CAPTURAS=<carpeta> guarda una captura de cada pantalla para revisarlas.

import { test, expect } from '@playwright/test';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { createClient } from '@libsql/client';
import { DB_E2E, JWT_E2E } from '../asistente/entorno.js';
import { facturaXml } from '../../../server/services/ingreso/__tests__/facturaDian.js';

const db = createClient({ url: `file:${DB_E2E}` });
const fila = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];

async function captura(page, nombre) {
  if (process.env.CAPTURAS) await page.screenshot({ path: join(process.env.CAPTURAS, `${nombre}.png`), fullPage: true });
}

const NUMERO = `E2E${Date.now()}`;
const XML = facturaXml({
  numero: NUMERO,
  cufe: `cufe-${NUMERO}`,
  proveedor: 'Importadora Barista S.A.S.',
  nit: '901555444',
  dv: '2',
  fecha: '2026-12-10',
  vencimiento: '2027-01-09',
  lineas: [
    { descripcion: 'Filtros de papel V60 x100', codigo: 'FV60', cantidad: 10, precio: 18000, iva: 19 },
    { descripcion: 'Molino manual Timemore C3', codigo: 'TM-C3', cantidad: 2, precio: 230000, iva: 19 },
    { descripcion: 'Flete nacional', codigo: null, cantidad: 1, precio: 25000, iva: 0 },
  ],
});
const archivoXml = { name: 'factura-electronica.xml', mimeType: 'application/xml', buffer: Buffer.from(XML) };
// PNG de 1 x 1 que el navegador sí abre (la app reduce la foto antes de enviarla).
// El modelo simulado no mira los bytes.
const foto = {
  name: 'factura.png',
  mimeType: 'image/png',
  buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64'),
};

const linea = (page, texto) => page.locator('article').filter({ has: page.getByRole('heading', { name: texto, level: 3 }) });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await db.execute(`INSERT OR IGNORE INTO products (id, name, category, price, stock_quantity, cost, is_active)
                    VALUES ('e2e-filtros-v60', 'Filtros de papel V60 x100', 'accesorio', 32000, 5, 15000, 1)`);
});

// La foto de la última prueba cuenta en el tope del día: no se lo cobra a las otras suites.
test.afterAll(async () => {
  await db.execute(`DELETE FROM asistente_consumo WHERE conversacion_id LIKE 'ingreso:imagen:%'`);
});

test.beforeEach(async ({ context }) => {
  const token = jwt.sign({ id: 1, role: 'admin' }, JWT_E2E, { expiresIn: '15m' });
  await context.addCookies([{ name: 'auth_token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await context.addInitScript(`document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = 'astro-dev-toolbar{display:none!important}';
    document.head.append(st);
  });`);
});

test('factura electrónica: XML sin IA, producto existente, producto nuevo y registro', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Factura de proveedor/ }).click();
  await expect(page.getByRole('heading', { name: '¿Cómo tiene la factura?' })).toBeVisible();
  await captura(page, 'f1-metodo');

  await page.locator('input[type="file"]:not([capture])').setInputFiles(archivoXml);
  await expect(page.getByText('Factura electrónica: 3 líneas')).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Proveedor', exact: true })).toHaveValue('Importadora Barista S.A.S.');
  await expect(page.getByLabel('NIT')).toHaveValue('901555444-2');
  await expect(page.getByText('Las líneas cuadran con el total de la factura.')).toBeVisible();
  // El flete se propone como "no es inventario".
  await expect(linea(page, 'Flete nacional')).toContainText('No es inventario');
  await captura(page, 'f2-revision');

  // Sin decidir todo, no deja registrar y marca lo que falta.
  await page.getByRole('button', { name: 'Registrar factura' }).click();
  await expect(page.getByRole('alert').filter({ hasText: /Faltan 2 datos para registrar/ })).toBeVisible();
  await expect(linea(page, 'Molino manual Timemore C3')).toHaveAttribute('data-estado', 'falta');

  // Línea 1: el producto parecido que ya existe; entran 20 unidades (paquetes sueltos).
  const filtros = linea(page, 'Filtros de papel V60 x100');
  await filtros.getByRole('button', { name: /Es este/ }).click();
  await expect(filtros.getByLabel('Unidades que entran a la tienda')).toHaveValue('10');
  await filtros.getByLabel('Unidades que entran a la tienda').fill('20');
  await expect(filtros).toContainText('$9.000'); // 180.000 / 20, sin IVA
  await expect(filtros).toContainText('Antes $15.000');

  // Línea 2: producto nuevo con la ficha de siempre, sin unidades propias.
  const molino = linea(page, 'Molino manual Timemore C3');
  await molino.getByRole('button', { name: 'Producto nuevo' }).click();
  const tipo = page.getByRole('dialog', { name: 'Producto nuevo' });
  await tipo.getByRole('button', { name: /^Accesorio/ }).click();
  await expect(page.getByText('Producto nuevo de la factura')).toBeVisible();
  await expect(page.getByLabel('Nombre en la tienda')).toHaveValue('Molino manual Timemore C3');
  await expect(page.getByLabel('Costo por unidad')).toHaveValue('230.000');
  await expect(page.getByLabel('Costo por unidad')).toHaveAttribute('readonly', '');
  await expect(page.getByLabel('Unidades que ingresan')).toHaveCount(0);
  await page.getByLabel('Precio de venta').fill('390000');
  await captura(page, 'f3-producto-nuevo');
  await page.getByRole('button', { name: 'Crear y volver a la factura' }).click();
  const crear = page.getByRole('dialog', { name: '¿Crear este producto?' });
  await expect(crear).toContainText('Con la factura');
  await crear.getByRole('button', { name: 'Crear y volver' }).click();

  await expect(page.getByRole('status').filter({ hasText: 'Producto creado' })).toBeVisible();
  await expect(molino).toContainText('Se suma a');
  await expect(molino.getByLabel('Unidades que entran a la tienda')).toHaveValue('2');
  await expect(page.getByText('Listo para registrar')).toBeVisible();
  await captura(page, 'f4-decidida');

  await page.getByRole('button', { name: 'Registrar factura' }).click();
  const registrar = page.getByRole('dialog', { name: '¿Registrar esta factura?' });
  await expect(registrar).toContainText('+20');
  await expect(registrar).toContainText('+2');
  await expect(registrar).toContainText('1 línea sin inventario');
  await captura(page, 'f5-confirmar');
  await registrar.getByRole('button', { name: 'Registrar factura' }).click();

  await expect(page.getByRole('heading', { name: 'Factura registrada' })).toBeVisible();
  await expect(page.getByText(/Entraron 22 unidades a 2 productos/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver en Finanzas' })).toHaveAttribute('href', '/admin/finanzas');
  await expect(page.getByText(/Ponerle la foto a Molino manual Timemore C3/)).toBeVisible();
  await captura(page, 'f6-registrada');

  const fac = await fila('SELECT * FROM purchase_invoices WHERE supplier_invoice_number = ?', [NUMERO]);
  expect(fac).toMatchObject({ state: 'confirmada', subtotal: 665000, amount_paid: 0, due_date: '2027-01-09' });
  expect(Number(fac.amount_due)).toBe(Number(fac.total_amount));
  const prov = await fila('SELECT * FROM product_suppliers WHERE id = ?', [fac.supplier_id]);
  expect(prov).toMatchObject({ name: 'Importadora Barista S.A.S.', tax_id: '901555444-2' });
  expect(await fila(`SELECT stock_quantity, cost FROM products WHERE id = 'e2e-filtros-v60'`)).toMatchObject({ stock_quantity: 25, cost: 9000 });
  expect(await fila(`SELECT stock_quantity, cost, price, is_active FROM products WHERE name = 'Molino manual Timemore C3'`))
    .toMatchObject({ stock_quantity: 2, cost: 230000, price: 390000, is_active: 0 });
});

test('la misma factura otra vez: avisa que ya está registrada y no deja sumarla', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Factura de proveedor/ }).click();
  await page.locator('input[type="file"]:not([capture])').setInputFiles(archivoXml);
  await expect(page.getByRole('alert').getByText('Esta factura ya está registrada')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Registrar factura' })).toBeDisabled();
  // Recuerda a qué productos se sumó cada línea con este proveedor.
  await expect(linea(page, 'Filtros de papel V60 x100')).toContainText('Igual que en la factura anterior');
  await expect(linea(page, 'Molino manual Timemore C3')).toContainText('Igual que en la factura anterior');
  await captura(page, 'f7-repetida');
});

test('foto con IA: línea en duda, corregir datos y borrador retomado al recargar', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Factura de proveedor/ }).click();
  await page.locator('input[type="file"][capture]').setInputFiles(foto);
  await expect(page.getByText('La IA leyó 4 líneas')).toBeVisible();

  const molino = linea(page, 'Molino manual Timemore C3');
  await expect(molino).toContainText('La lectura de esta línea quedó en duda');
  // La línea en duda abre sus datos para compararlos.
  await expect(molino.getByLabel('Subtotal sin IVA')).toHaveValue('460.000');
  await molino.getByRole('button', { name: 'Está bien así' }).click();
  await expect(molino).not.toContainText('quedó en duda');
  await captura(page, 'f8-foto');

  // Un producto que se vende por presentaciones no se puede elegir.
  const prensa = linea(page, 'Prensa francesa Hario 350 ml');
  await prensa.getByRole('button', { name: /Elegir producto|Otro producto/ }).click();
  const hoja = page.getByRole('dialog', { name: '¿A qué producto se suma?' });
  await hoja.getByLabel('Buscar producto').fill('huila');
  await expect(hoja.getByRole('button', { name: /Café Huila 500 g/ })).toBeDisabled();
  await hoja.getByLabel('Buscar producto').fill('');
  await hoja.getByRole('button', { name: 'Cerrar' }).click();

  // Recarga: la factura sigue ahí, con un aviso propio para descartarla.
  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Retomamos la factura' })).toBeVisible();
  await expect(linea(page, 'Molino manual Timemore C3')).not.toContainText('quedó en duda');
  await page.getByRole('status').getByRole('button', { name: 'Descartar' }).click();
  const descartar = page.getByRole('dialog', { name: '¿Descartar esta factura?' });
  await descartar.getByRole('button', { name: 'Descartar factura' }).click();
  await expect(page.getByRole('heading', { name: '¿Qué va a ingresar a la tienda?' })).toBeVisible();
});
