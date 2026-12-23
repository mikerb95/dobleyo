// Ayudas compartidas por las pruebas de Material Management. La base es la
// SQLite temporal de las pruebas del asistente (nunca Turso).

import { expect } from '@playwright/test';
import jwt from 'jsonwebtoken';
import { join } from 'path';
import { createClient } from '@libsql/client';
import { DB_E2E, JWT_E2E } from '../asistente/entorno.js';

export const db = createClient({ url: `file:${DB_E2E}` });
export const fila = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];

export const hoy = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(new Date());

export async function captura(page, nombre, info) {
  if (process.env.CAPTURAS) {
    await page.screenshot({ path: join(process.env.CAPTURAS, `materiales-${info.project.name}-${nombre}.png`), fullPage: true });
  }
}

/** Sesión de admin (el mismo JWT que emite el login) y sin la barra de Astro. */
export async function prepararSesion(context) {
  const token = jwt.sign({ id: 1, role: 'admin' }, JWT_E2E, { expiresIn: '15m' });
  await context.addCookies([{ name: 'auth_token', value: token, domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  await context.addInitScript(`document.addEventListener('DOMContentLoaded', () => {
    const st = document.createElement('style');
    st.textContent = 'astro-dev-toolbar{display:none!important}';
    document.head.append(st);
  });`);
}

/** Lote verde de 120 kg en GREEN-A-01 y 40 kg enviados a la tostadora, por la API real. */
export async function sembrarLote(page) {
  const res = await page.request.post('/api/coffee/opening-stock', {
    data: {
      stage: 'green', farm: 'finca-rosa', variety: 'CAT', process: 'HUM', climate: 'TEMP',
      kg: 120, location: 'GREEN-A-01', storageDate: hoy,
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { lotId } = await res.json();
  const envio = await page.request.post('/api/coffee/send-roasting', { data: { lotId, quantitySent: 40 } });
  expect(envio.status()).toBe(201);
  return lotId;
}

/**
 * En ningún tamaño se sale nada del ancho de la pantalla: las tablas se
 * desplazan dentro de su contenedor. Chrome ensancha la página entera (y
 * achica la letra) si algo, aunque sea un texto oculto para lectores de
 * pantalla, escapa del recorte de la tabla.
 */
export async function sinDesborde(page) {
  const { width } = page.viewportSize();
  const ancho = await page.evaluate(() => ({ vw: window.innerWidth, doc: document.documentElement.scrollWidth }));
  expect(ancho).toEqual({ vw: width, doc: width });
}

export async function elegirOpcion(select, texto) {
  const value = await select.locator('option', { hasText: texto }).first().getAttribute('value');
  expect(value, `opción "${texto}"`).toBeTruthy();
  await select.selectOption(value);
}

const ESTILO = ['backgroundColor', 'color', 'borderTopColor', 'textDecorationLine', 'textDecorationColor', 'boxShadow', 'opacity'];

/** Estilo visible de un elemento (o de su primera celda, si es una fila). */
async function estilo(loc) {
  return loc.evaluate((el, props) => {
    const target = el.tagName === 'TR' ? el.querySelector('td') : el;
    const cs = getComputedStyle(target);
    return Object.fromEntries(props.map((p) => [p, cs[p]]));
  }, ESTILO);
}

/** Pasa el mouse y devuelve si el elemento cambió de aspecto. */
export async function cambiaAlPasar(page, loc) {
  await page.mouse.move(0, 0);
  await loc.scrollIntoViewIfNeeded();
  const antes = await estilo(loc);
  await loc.hover();
  await page.waitForTimeout(180);
  const despues = await estilo(loc);
  await page.mouse.move(0, 0);
  return ESTILO.some((p) => antes[p] !== despues[p]);
}
