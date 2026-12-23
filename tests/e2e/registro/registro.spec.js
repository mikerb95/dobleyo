// App de registro (/admin/registrar) en un celular simulado, con la base
// SQLite temporal de las pruebas del asistente. La sesión se arma firmando el
// mismo JWT que emite el login.
//
// Revisa que todo aviso sea de la app: calendario propio (sin el selector de
// fecha del navegador), errores junto a la pregunta, avisos con "Reintentar" y
// modal de sesión vencida.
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
  if (process.env.CAPTURAS) await page.screenshot({ path: join(process.env.CAPTURAS, `registro-${nombre}.png`), fullPage: true });
}

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const pad = (n) => String(n).padStart(2, '0');

// "Otra fecha" se prueba con hace dos días: ayer ya tiene su propia opción.
const otroDia = (() => {
  const d = new Date();
  d.setDate(d.getDate() - 2);
  return d;
})();
const otroDiaISO = `${otroDia.getFullYear()}-${pad(otroDia.getMonth() + 1)}-${pad(otroDia.getDate())}`;
const otroDiaLargo = `${otroDia.getDate()} de ${MESES[otroDia.getMonth()]} de ${otroDia.getFullYear()}`;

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

const pregunta = (page, texto) => page.getByRole('heading', { level: 1, name: texto });

/**
 * Recorre "Llegó café de la finca" hasta el resumen: finca de la lista,
 * llegada de hace dos días (elegida en el calendario de la app) y café ya
 * en bodega.
 */
async function hastaElResumen(page, { aroma, capturas = false } = {}) {
  await page.goto('/admin/registrar');
  await page.getByRole('button', { name: /Llegó café de la finca/ }).click();

  await expect(pregunta(page, '¿De qué finca es el café?')).toBeVisible();
  await expect(page.getByRole('progressbar', { name: 'Avance del registro' })).toBeVisible();
  if (capturas) await captura(page, '2-finca');
  await page.getByRole('radio', { name: /Finca Rosa/ }).click();

  await expect(pregunta(page, '¿Qué variedad es?')).toBeVisible();
  await page.getByRole('radio').first().click();
  await expect(pregunta(page, '¿Cómo se procesó?')).toBeVisible();
  await page.getByRole('radio', { name: /^Lavado/ }).click();
  await expect(pregunta(page, '¿Cómo estuvo el clima en la recolección?')).toBeVisible();
  await page.getByRole('radio').first().click();

  await expect(pregunta(page, '¿Cuántos kilos le compró al caficultor?')).toBeVisible();
  await page.getByRole('textbox', { name: '¿Cuántos kilos le compró al caficultor?' }).fill('62');
  await page.getByRole('button', { name: /^Siguiente/ }).click();

  await expect(pregunta(page, '¿Cuánto le pagó al caficultor?')).toBeVisible();
  await page.getByRole('button', { name: 'Saltar', exact: true }).click();

  // Fecha: "Otra fecha" abre el calendario de la app, nunca el del navegador.
  await expect(pregunta(page, '¿Cuándo llegó el café?')).toBeVisible();
  await page.getByRole('radio', { name: /Otra fecha/ }).click();
  const calendario = page.getByRole('dialog', { name: '¿Cuándo llegó el café?' });
  await expect(calendario).toBeVisible();
  await expect(page.locator('input[type="date"]')).toHaveCount(0);
  await expect(calendario.locator('button[tabindex="0"]')).toBeFocused();
  if (capturas) await captura(page, '3-calendario');
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowLeft');
  const dia = calendario.getByRole('button', { name: `${DIAS[otroDia.getDay()]} ${otroDiaLargo}` });
  await expect(dia).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(calendario).toBeHidden();

  await expect(pregunta(page, '¿Ya está guardado en la bodega?')).toBeVisible();
  await page.getByRole('radio', { name: /^Sí/ }).click();

  // Sin kilos, el error sale junto a la pregunta (no en un globo del navegador).
  await expect(pregunta(page, '¿Cuántos kilos entraron a la bodega?')).toBeVisible();
  const kilos = page.getByRole('textbox', { name: '¿Cuántos kilos entraron a la bodega?' });
  await page.getByRole('button', { name: /^Siguiente/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Escriba cuántos kilos entraron.' })).toBeVisible();
  await expect(kilos).toHaveAttribute('aria-invalid', 'true');
  if (capturas) await captura(page, '4-error-kilos');
  await kilos.fill('58');
  await expect(page.getByRole('alert').filter({ hasText: 'Escriba cuántos kilos entraron.' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Siguiente/ }).click();

  await expect(pregunta(page, '¿En qué estante quedó?')).toBeVisible();
  await page.locator('main [role="radio"]:not([disabled])').first().click();

  await expect(pregunta(page, '¿A qué huele este café?')).toBeVisible();
  await page.getByRole('textbox', { name: '¿A qué huele este café?' }).fill(aroma);
  await page.getByRole('button', { name: /^Siguiente/ }).click();
  await expect(pregunta(page, '¿Qué notas de sabor tiene?')).toBeVisible();
  await page.getByRole('button', { name: 'Saltar', exact: true }).click();

  await expect(pregunta(page, 'Revise antes de guardar')).toBeVisible();
}

test('llegó café: recorre las preguntas, elige la fecha en el calendario de la app y guarda el lote', async ({ page }) => {
  const aroma = `Panela y mandarina ${Date.now()}`;
  await page.goto('/admin/registrar');
  await expect(page.getByRole('heading', { name: /^Pendientes/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Actualizar pendientes' })).toBeVisible();
  await captura(page, '1-inicio');

  await hastaElResumen(page, { aroma, capturas: true });
  await expect(page.getByRole('button', { name: /^Finca\s*Finca Rosa/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Kilos comprados\s*62 kg/ })).toBeVisible();
  await expect(page.getByRole('button', { name: new RegExp(`^Fecha de llegada\\s*${otroDiaLargo}`) })).toBeVisible();
  await captura(page, '5-resumen');

  // Cambiar un dato desde el resumen y volver a él.
  await page.getByRole('button', { name: /^Fecha de llegada/ }).click();
  await expect(pregunta(page, '¿Cuándo llegó el café?')).toBeVisible();
  await expect(page.getByRole('radio', { name: new RegExp(otroDiaLargo) })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: /^Siguiente/ }).click();
  await expect(pregunta(page, 'Revise antes de guardar')).toBeVisible();

  await page.getByRole('button', { name: /Registrar la llegada/ }).click();
  const titulo = pregunta(page, 'Café registrado y guardado');
  await expect(titulo).toBeVisible();
  await expect(titulo).toBeFocused();
  const codigo = (await page.locator('p', { hasText: 'Código del lote' }).locator('strong').textContent()).trim();
  expect(codigo.length).toBeGreaterThan(5);
  await page.waitForTimeout(1200); // sello y chulo terminan de dibujarse
  await captura(page, '6-listo');

  const cosecha = await fila('SELECT * FROM coffee_harvests WHERE lot_id = ?', [codigo]);
  expect(cosecha).toMatchObject({ aroma, process: 'HUM' });
  expect(Number(cosecha.harvest_weight_kg)).toBe(62);
  expect(String(cosecha.created_at).slice(0, 10)).toBe(otroDiaISO);
  const bodega = await fila('SELECT * FROM green_coffee_inventory WHERE lot_id = ?', [codigo]);
  expect(Number(bodega.weight_kg)).toBe(58);
});

test('error al guardar: aviso de la app con "Reintentar" y sin lotes repetidos', async ({ page }) => {
  const aroma = `Reintento ${Date.now()}`;
  await hastaElResumen(page, { aroma });

  let fallar = true;
  await page.route('**/api/coffee/harvest', async (route) => {
    if (!fallar) return route.continue();
    fallar = false;
    await route.fulfill({ status: 500, json: { success: false, error: 'La base de datos no respondió.' } });
  });

  await page.getByRole('button', { name: /Registrar la llegada/ }).click();
  const aviso = page.getByRole('alert').filter({ hasText: 'No se pudo guardar' });
  await expect(aviso).toBeVisible();
  await expect(aviso).toContainText('La base de datos no respondió.');
  await expect(pregunta(page, 'Revise antes de guardar')).toBeVisible();
  await captura(page, '7-error-guardar');

  await aviso.getByRole('button', { name: /Reintentar/ }).click();
  await expect(pregunta(page, 'Café registrado y guardado')).toBeVisible();
  const total = await fila('SELECT COUNT(*) n FROM coffee_harvests WHERE aroma = ?', [aroma]);
  expect(Number(total.n)).toBe(1);
});

test('sesión vencida al guardar: modal de la app y no se pierde lo respondido', async ({ page }) => {
  const aroma = `Sesión ${Date.now()}`;
  await hastaElResumen(page, { aroma });

  await page.route('**/api/auth/refresh', (route) => route.fulfill({ status: 401, json: { success: false, error: 'Sesión vencida' } }));
  await page.route('**/api/coffee/harvest', (route) => route.fulfill({ status: 401, json: { success: false, error: 'No autorizado' } }));

  await page.getByRole('button', { name: /Registrar la llegada/ }).click();
  const modal = page.getByRole('dialog', { name: 'Su sesión se cerró' });
  await expect(modal).toBeVisible();
  await expect(modal.getByRole('link', { name: 'Ingresar de nuevo' })).toHaveAttribute('href', '/admin/login?redirect=%2Fadmin%2Fregistrar');
  await expect(page.getByRole('alert').filter({ hasText: 'No se pudo guardar' })).toHaveCount(0);
  await captura(page, '8-sesion');

  await modal.getByRole('button', { name: 'Ahora no' }).click();
  await expect(modal).toBeHidden();
  await expect(pregunta(page, 'Revise antes de guardar')).toBeVisible();
  await expect(page.getByRole('button', { name: /^Finca\s*Finca Rosa/ })).toBeVisible();
  const total = await fila('SELECT COUNT(*) n FROM coffee_harvests WHERE aroma = ?', [aroma]);
  expect(Number(total.n)).toBe(0);
});

test('cerrar a mitad guarda el avance y al volver se puede empezar de cero', async ({ page }) => {
  await page.goto('/admin/registrar');
  await page.getByRole('button', { name: /Café que ya tengo/ }).click();
  const primera = (await page.locator('main h1').textContent()).trim();
  await page.locator('main [role="radio"]').first().click();
  await expect(pregunta(page, primera)).toBeHidden();
  const segunda = (await page.locator('main h1').textContent()).trim();

  await page.getByRole('button', { name: 'Cerrar', exact: true }).click();
  const guardado = page.getByRole('status').filter({ hasText: 'Su avance quedó guardado' });
  await expect(guardado).toBeVisible();
  await expect(page.getByRole('button', { name: /Llegó café de la finca/ })).toBeVisible();
  await captura(page, '9-avance-guardado');

  await page.getByRole('button', { name: /Café que ya tengo/ }).click();
  await expect(pregunta(page, segunda)).toBeVisible();
  const retomado = page.getByRole('status').filter({ hasText: 'Retomamos donde iba' });
  await expect(retomado).toBeVisible();
  await expect(guardado).toBeHidden();
  await captura(page, '10-retomado');

  await retomado.getByRole('button', { name: /Empezar de cero/ }).click();
  await expect(pregunta(page, primera)).toBeVisible();
  await expect(page.getByText(/^Paso 1 de \d+$/)).toBeVisible();
});

test('con movimiento reducido el aviso se queda su tiempo y después se cierra solo', async ({ page }) => {
  // styles.css acorta toda animación a 0,01 ms con !important: el aviso no puede
  // depender del fin de la animación de su barra para cerrarse.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/admin/registrar');
  await page.getByRole('button', { name: /Café que ya tengo/ }).click();
  const primera = (await page.locator('main h1').textContent()).trim();
  await page.locator('main [role="radio"]').first().click();
  await expect(pregunta(page, primera)).toBeHidden();
  await page.getByRole('button', { name: 'Cerrar', exact: true }).click();

  const aviso = page.getByRole('status').filter({ hasText: 'Su avance quedó guardado' });
  await expect(aviso).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(aviso).toBeVisible();
  await expect(aviso).toBeHidden({ timeout: 6000 });
});
