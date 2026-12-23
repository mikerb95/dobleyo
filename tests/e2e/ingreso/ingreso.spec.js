// App de ingreso en un celular simulado, con el MODELO SIMULADO (US$0).
// La sesión se arma firmando el mismo JWT que emite el login.
//
// Con CAPTURAS=<carpeta> guarda una captura de cada pantalla para revisarlas.

import { test, expect } from '@playwright/test';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { createClient } from '@libsql/client';
import { DB_E2E, JWT_E2E } from '../asistente/entorno.js';

const db = createClient({ url: `file:${DB_E2E}` });
const fila = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];

async function captura(page, nombre) {
  if (process.env.CAPTURAS) await page.screenshot({ path: join(process.env.CAPTURAS, `${nombre}.png`), fullPage: true });
}

test.beforeEach(async ({ context }) => {
  const token = jwt.sign({ id: 1, role: 'admin' }, JWT_E2E, { expiresIn: '15m' });
  await context.addCookies([{ name: 'auth_token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  // La barra de desarrollo de Astro (solo en dev) tapa el pie de la app en un celular.
  await context.addInitScript(`document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = 'astro-dev-toolbar{display:none!important}';
    document.head.append(st);
  });`);
});

test('café: escribe, la IA llena, avisa del parecido y crea el producto', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await expect(page.getByRole('heading', { name: '¿Qué va a ingresar a la tienda?' })).toBeVisible();
  await captura(page, '1-inicio');

  await page.getByRole('button', { name: /^Café/ }).click();
  await expect(page.getByRole('heading', { name: '¿Cómo quiere llenar la ficha?' })).toBeVisible();
  await expect(page.getByText('Fotos con IA hoy: quedan 30 de 30.')).toBeVisible();
  await captura(page, '2-metodo');

  await page.getByRole('button', { name: /Escribir o dictar/ }).click();
  await page.getByRole('textbox', { name: 'Datos del producto' }).fill('Sidra honey de Pitalito, Huila, 1.700 a 1.850 metros, bolsa de 250 g.');
  await captura(page, '3-texto');
  await page.getByRole('button', { name: 'Llenar el formulario' }).click();

  // Revisión con lo que leyó la IA.
  await expect(page.getByRole('heading', { name: '¿Ya existe en la tienda?' })).toBeVisible();
  await expect(page.getByLabel('Municipio')).toHaveValue('Pitalito');
  await expect(page.getByLabel('Variedad')).toHaveValue('Sidra');
  await expect(page.getByText('Revisar', { exact: true })).toBeVisible(); // el puntaje SCA quedó en duda
  await page.getByLabel('Precio de venta').fill('52000');
  await page.getByLabel('Costo por unidad').fill('31000');
  await page.getByLabel('Unidades que ingresan').fill('12');
  await expect(page.getByText('Margen: 40 %')).toBeVisible();
  await captura(page, '4-revision');

  await page.getByRole('button', { name: 'Ninguno, es un producto nuevo' }).click();
  await page.getByRole('button', { name: 'Guardar producto' }).click();
  // Antes de crear, un modal propio de la app (nada de confirm() del navegador).
  const confirmar = page.getByRole('dialog', { name: '¿Crear este producto?' });
  await expect(confirmar).toBeVisible();
  await expect(confirmar).toContainText('Pitalito Sidra Honey');
  await expect(confirmar).toContainText('$52.000');
  await captura(page, '4b-confirmar');
  await confirmar.getByRole('button', { name: 'Crear producto' }).click();
  await expect(page.getByRole('heading', { name: 'Producto creado' })).toBeVisible();
  // Queda oculto: la app no carga la foto, se pone en Productos del panel.
  await expect(page.getByText(/oculto en la tienda/)).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ponerle la foto en Productos' })).toHaveAttribute('href', '/admin/productos');
  await captura(page, '5-listo');

  const p = await fila("SELECT * FROM products WHERE name = 'Pitalito Sidra Honey'");
  expect(p).toMatchObject({ category: 'cafe', origin: 'Pitalito, Huila', variety: 'Sidra', price: 52000, stock_quantity: 12, is_active: 0 });
});

test('accesorio parecido a uno existente: suma unidades sin crear duplicado', async ({ page }) => {
  await db.execute(`INSERT OR IGNORE INTO products (id, name, category, brand, price, stock_quantity, is_active)
                    VALUES ('e2e-prensa-hario', 'Prensa francesa Hario 350 ml', 'accesorio', 'Hario', 95000, 2, 1)`);
  const antes = Number((await fila("SELECT stock_quantity s FROM products WHERE id = 'e2e-prensa-hario'")).s);

  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Accesorio/ }).click();
  await page.getByRole('button', { name: /Escribir o dictar/ }).click();
  await page.getByRole('textbox', { name: 'Datos del producto' }).fill('Prensa francesa Hario de 350 ml, vidrio y acero.');
  await page.getByRole('button', { name: 'Llenar el formulario' }).click();

  await expect(page.getByText('Prensa francesa Hario 350 ml', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Es este' }).first().click();
  await page.getByLabel('Unidades que ingresan').fill('5');
  await captura(page, '6-reabastecer');
  await page.getByRole('button', { name: /Sumar 5 unidades/ }).click();
  await expect(page.getByRole('heading', { name: 'Unidades sumadas' })).toBeVisible();

  const despues = Number((await fila("SELECT stock_quantity s FROM products WHERE id = 'e2e-prensa-hario'")).s);
  expect(despues).toBe(antes + 5);
});

test('café que se vende por presentaciones: no suma unidades sueltas y lleva al panel', async ({ page }) => {
  await db.execute(`INSERT OR IGNORE INTO products (id, name, category, origin, variety, price, stock_quantity, is_active)
                    VALUES ('e2e-sidra-reserva', 'Pitalito Sidra Reserva', 'cafe', 'Pitalito, Huila', 'Sidra', 60000, 0, 1)`);
  if (!(await fila("SELECT 1 FROM product_variants WHERE product_id = 'e2e-sidra-reserva'"))) {
    await db.execute(`INSERT INTO product_variants (product_id, size_label, price_cop, stock_quantity)
                      VALUES ('e2e-sidra-reserva', '250 g', 60000, 4), ('e2e-sidra-reserva', '500 g', 112000, 2)`);
  }

  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Café/ }).click();
  await page.getByRole('button', { name: /Escribir o dictar/ }).click();
  await page.getByRole('textbox', { name: 'Datos del producto' }).fill('Sidra de Pitalito, Huila, en bolsas de 250 y 500 g.');
  await page.getByRole('button', { name: 'Llenar el formulario' }).click();

  const item = page.getByRole('listitem').filter({ hasText: 'Pitalito Sidra Reserva' });
  await expect(item).toContainText('se vende por presentaciones');
  await item.getByRole('button', { name: 'Es este' }).click();

  await expect(page.getByRole('heading', { name: 'Pitalito Sidra Reserva se vende por presentaciones' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pitalito Sidra Reserva se vende por presentaciones' })).toBeFocused();
  await expect(page.getByLabel('Unidades que ingresan')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Abrir Productos en el panel' })).toHaveAttribute('href', '/admin/productos');
  await captura(page, '7-presentaciones');

  const total = await fila("SELECT SUM(stock_quantity) s FROM product_variants WHERE product_id = 'e2e-sidra-reserva'");
  expect(Number(total.s)).toBe(6);
});

test('sin fotos de hoy: la cámara se apaga y el archivo acepta solo PDF', async ({ page }) => {
  // El servidor ya se prueba en Vitest; aquí se simula el estado "tope alcanzado".
  await page.route('**/api/ingreso/estado', async (route) => {
    const respuesta = await route.fetch();
    const cuerpo = await respuesta.json();
    cuerpo.data.fotos = { usadas: 30, limite: 30, restantes: 0 };
    await route.fulfill({ response: respuesta, json: cuerpo });
  });

  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Café/ }).click();
  await expect(page.getByText(/Ya se usaron las 30 fotos con IA de hoy/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Tomar una foto/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /Subir la ficha/ })).toBeEnabled();
  await expect(page.locator('input[type="file"]:not([capture])')).toHaveAttribute('accept', 'application/pdf');
  await expect(page.getByRole('button', { name: /Escribir o dictar/ })).toBeEnabled();
  await captura(page, '8-sin-fotos');
});

test('sin IA a mano: el formulario pide los datos mínimos', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Accesorio/ }).click();
  await page.getByRole('button', { name: /Llenar a mano/ }).click();
  await page.getByRole('button', { name: 'Guardar producto' }).click();
  // Aviso de la app arriba, error junto a cada campo y el foco en el primero.
  await expect(page.getByRole('alert').filter({ hasText: 'Faltan 2 datos para guardar' })).toBeVisible();
  await expect(page.getByText('Escriba el nombre del producto.')).toBeVisible();
  await expect(page.getByLabel(/^Nombre en la tienda/)).toBeFocused();
  await expect(page.getByLabel(/^Nombre en la tienda/)).toHaveAttribute('aria-invalid', 'true');
  await captura(page, '9-faltan-datos');
});

test('borrador retomado tras recargar: aviso propio y descarte con modal de la app', async ({ page }) => {
  await page.goto('/admin/ingreso');
  await page.getByRole('button', { name: /^Accesorio/ }).click();
  await page.getByRole('button', { name: /Llenar a mano/ }).click();
  await page.getByLabel(/^Nombre en la tienda/).fill('Molino manual de prueba');

  await page.reload();
  await expect(page.getByRole('status').filter({ hasText: 'Retomamos su borrador' })).toBeVisible();
  await expect(page.getByLabel(/^Nombre en la tienda/)).toHaveValue('Molino manual de prueba');

  // Sin pantallas atrás, la flecha pide confirmar en un modal (no en confirm()).
  await page.getByRole('button', { name: 'Atrás' }).click();
  const descartar = page.getByRole('dialog', { name: '¿Descartar este borrador?' });
  await expect(descartar).toBeVisible();
  await descartar.getByRole('button', { name: 'Seguir revisando' }).click();
  await expect(descartar).toBeHidden();
  await expect(page.getByLabel(/^Nombre en la tienda/)).toHaveValue('Molino manual de prueba');

  await page.getByRole('button', { name: 'Atrás' }).click();
  await descartar.getByRole('button', { name: 'Descartar borrador' }).click();
  await expect(page.getByRole('heading', { name: '¿Qué va a ingresar a la tienda?' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Borrador descartado' })).toBeVisible();
});
