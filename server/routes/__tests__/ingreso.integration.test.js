// API de ingreso de punta a punta con el MODELO SIMULADO (US$0): base real
// con todas las migraciones, foto y PDF como cuerpo binario, caché por huella,
// respuestas cortadas o rechazadas, creación de productos y suma de stock.
// Se mockea solo la autenticación. Nunca llama a la API real: la prueba sin
// clave vacía ANTHROPIC_API_KEY antes de apagar el modelo simulado.

import { describe, it, expect, beforeAll, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { sembrar, migrarBaseTemporal } from '../../services/asistente/__tests__/escenario.js';

const dbFile = join(mkdtempSync(join(tmpdir(), 'dobleyo-ingreso-api-')), 'test.db');
process.env.TURSO_DATABASE_URL = `file:${dbFile}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.ASISTENTE_MODELO_FALSO = '1';

const sesion = { user: { id: 1, role: 'admin' } };

vi.mock('../../auth.js', () => ({
  authenticateToken: (req, _res, next) => { req.user = sesion.user; next(); },
  requireRole: (roles) => (req, res, next) => {
    const permitidos = Array.isArray(roles) ? roles : [roles];
    if (permitidos.includes(req.user?.role)) return next();
    res.status(403).json({ error: 'Permisos insuficientes' });
  },
}));

// Sin MercadoLibre en pruebas.
vi.mock('../../services/mlStock.js', () => ({ scheduleStockSync: vi.fn() }));

let app;
let query;

// JPEG mínimo: el modelo simulado no mira los bytes, el servidor sí el tipo y la huella.
const foto = (n = 0) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, n, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);

// PDF mínimo hecho a mano: una página por texto ('' = página sin texto, como un escaneo).
// El texto va en renglones cortos: lo que se sale de la página no se extrae.
function pdfDe(paginas) {
  const objetos = [];
  const idPagina = (i) => 4 + i * 2;
  objetos[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objetos[2] = `<< /Type /Pages /Kids [${paginas.map((_, i) => `${idPagina(i)} 0 R`).join(' ')}] /Count ${paginas.length} >>`;
  objetos[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  paginas.forEach((texto, i) => {
    const renglones = texto.match(/.{1,80}(\s|$)/g) ?? [];
    const flujo = texto ? `BT /F1 10 Tf 12 TL 40 760 Td ${renglones.map((r) => `(${r.trim()}) Tj T*`).join(' ')} ET` : '';
    objetos[idPagina(i)] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${idPagina(i) + 1} 0 R >>`;
    objetos[idPagina(i) + 1] = `<< /Length ${Buffer.byteLength(flujo)} >>\nstream\n${flujo}\nendstream`;
  });
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (let id = 1; id < objetos.length; id++) {
    offsets[id] = Buffer.byteLength(pdf);
    pdf += `${id} 0 obj\n${objetos[id]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objetos.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objetos.length; id++) pdf += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objetos.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const FICHA_PDF = 'Ficha tecnica. Cafe de especialidad de Pitalito, Huila. Variedad Sidra, proceso honey rojo, '
  + 'altura de 1700 a 1850 metros. Tueste medio. Bolsa de 250 g en grano. Productor: Finca Los Naranjos. '
  + 'Secado en marquesina durante 18 dias. Cosecha 2026.';

// Leer PDF carga pdf.js: la primera vez, con toda la suite en paralelo, pasa de los 5 s por defecto.
const CON_PDF = 30_000;

const consumos = async () => Number((await query('SELECT COUNT(*) n FROM asistente_consumo')).rows[0].n);

beforeAll(async () => {
  migrarBaseTemporal(dbFile);
  ({ query } = await import('../../db.js'));
  await sembrar(query);
  await query(`INSERT INTO asistente_topes (id, empresa_usd, usuario_usd) VALUES (1, 5, 2)
               ON CONFLICT(id) DO UPDATE SET empresa_usd = 5, usuario_usd = 2`);
  await query(`INSERT INTO products (id, name, category, origin, variety, price, stock_quantity, is_active)
               VALUES ('tst-pitalito-sidra', 'Pitalito Sidra', 'cafe', 'Pitalito, Huila', 'Sidra', 52000, 4, 1)`);
  const { ingresoRouter } = await import('../ingreso.js');
  app = express();
  app.use(express.json());
  app.use('/api/ingreso', ingresoRouter);
}, 120_000);

describe('API de ingreso', () => {
  it('el estado dice que la IA está disponible (simulada)', async () => {
    const r = await request(app).get('/api/ingreso/estado');
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ ia: 'disponible', simulada: true });
  });

  it('solo admin', async () => {
    sesion.user = { id: 2, role: 'caficultor' };
    const r = await request(app).get('/api/ingreso/estado');
    sesion.user = { id: 1, role: 'admin' };
    expect(r.status).toBe(403);
  });

  it('lee una foto, registra el consumo y la segunda vez sale de la caché sin costo', async () => {
    const antes = (await query('SELECT COUNT(*) n FROM asistente_consumo')).rows[0].n;
    const r1 = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(1));
    expect(r1.status).toBe(200);
    expect(r1.body.data).toMatchObject({ valido: true, fuente: 'imagen', desdeCache: false });
    expect(r1.body.data.borrador).toMatchObject({ department: 'Huila', variety: 'Sidra' });
    expect(r1.body.data.costoUsd).toBeGreaterThan(0);

    const r2 = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(1));
    expect(r2.body.data).toMatchObject({ desdeCache: true, costoUsd: 0 });
    const despues = (await query('SELECT COUNT(*) n FROM asistente_consumo')).rows[0].n;
    expect(Number(despues) - Number(antes)).toBe(1);
  });

  it('lee texto y pide la redacción a partir de los campos', async () => {
    const r = await request(app).post('/api/ingreso/leer?tipo=accesorio').send({ texto: 'Prensa francesa Hario de 350 ml, vidrio.' });
    expect(r.status).toBe(200);
    expect(r.body.data.borrador.subcategory).toBe('prensa');
    const c = await request(app).post('/api/ingreso/leer?tipo=cafe').send({ campos: { variety: 'Geisha', department: 'Huila' } });
    expect(c.body.data.fuente).toBe('campos');
  });

  it('rechaza tipos, archivos y textos inválidos con mensajes claros', async () => {
    expect((await request(app).post('/api/ingreso/leer?tipo=vino').send({ texto: 'algo largo de verdad' })).status).toBe(400);
    expect((await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/gif').send(Buffer.from('GIF89a'))).status).toBe(400);
    expect((await request(app).post('/api/ingreso/leer?tipo=cafe').send({ texto: 'corto' })).status).toBe(422);
    const pdfRoto = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'application/pdf').send(Buffer.from('%PDF-roto'));
    expect(pdfRoto.status).toBe(422);
  }, CON_PDF);

  it('con el tope agotado no llama al modelo', async () => {
    await query('UPDATE asistente_topes SET empresa_usd = 0, usuario_usd = 0 WHERE id = 1');
    const r = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(9));
    await query('UPDATE asistente_topes SET empresa_usd = 5, usuario_usd = 2 WHERE id = 1');
    expect(r.status).toBe(429);
  });

  it('encuentra el producto parecido', async () => {
    const r = await request(app).post('/api/ingreso/parecidos').send({ borrador: { category: 'cafe', name: 'Sidra Honey', municipality: 'Pitalito' } });
    expect(r.body.data.find((p) => p.id === 'tst-pitalito-sidra')).toMatchObject({ stock: 4, presentaciones: 0 });
  });

  it('un PDF con texto va como texto; uno escaneado, como documento; uno largo escaneado no', async () => {
    const { prepararMaterial } = await import('../../services/ingreso/lector.js');
    const pdf = (paginas) => prepararMaterial('cafe', { contentType: 'application/pdf', buffer: pdfDe(paginas) });

    const conTexto = await pdf([FICHA_PDF]);
    expect(conTexto.bloques[0].type).toBe('text');
    expect(conTexto.bloques[0].text).toContain('Pitalito');
    expect(conTexto.bloques[0].text).not.toMatch(/-- \d+ of \d+ --/);

    expect((await pdf([''])).bloques[0].type).toBe('document');
    await expect(pdf(['', '', '', '', ''])).rejects.toMatchObject({ status: 422 });
    // Antes, las marcas de página de pdf-parse sumaban más de 150 caracteres y
    // un escaneo largo pasaba por PDF con texto.
    await expect(pdf(Array(12).fill(''))).rejects.toMatchObject({ status: 422, message: expect.stringContaining('12 páginas') });

    const r = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'application/pdf').send(pdfDe([FICHA_PDF]));
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ valido: true, fuente: 'pdf' });
  }, CON_PDF);

  it('una respuesta cortada, ilegible o rechazada también cuenta como gasto y no se guarda', async () => {
    const { forzarRespuesta } = await import('../../services/ingreso/falso.js');
    const leer = () => request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(20));
    const inicio = await consumos();

    forzarRespuesta({ stop_reason: 'max_tokens', content: [{ type: 'text', text: '{"es_ficha_valida": tr' }] });
    expect((await leer()).status).toBe(502);
    forzarRespuesta({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"es_ficha_valida": "quizás"}' }] });
    expect((await leer()).status).toBe(502);
    forzarRespuesta({ stop_reason: 'refusal', content: [] });
    expect((await leer()).status).toBe(422);
    expect(await consumos()).toBe(inicio + 3);

    // Ninguna de las tres quedó en caché: la siguiente lectura sí llama al modelo.
    const bien = await leer();
    expect(bien.status).toBe(200);
    expect(bien.body.data.desdeCache).toBe(false);
    expect(await consumos()).toBe(inicio + 4);
  });

  it('la caché guarda la lectura cruda con la versión de las instrucciones y no usa filas viejas', async () => {
    const { claveDeCache, huellaDe } = await import('../../services/ingreso/lector.js');
    const f = foto(40);
    // Fila con el formato anterior (clave = huella del archivo, resultado ya normalizado).
    await query(`INSERT INTO ingreso_analisis (huella, tipo, fuente, modelo, resultado, costo_usd, usuario_id) VALUES (?, 'cafe', 'imagen', 'viejo', ?, 0, 1)`,
      [huellaDe(f), JSON.stringify({ valido: true, borrador: { name: 'Viejo' }, dudosos: [] })]);

    const r = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(f);
    expect(r.body.data.desdeCache).toBe(false);
    expect(r.body.data.borrador.name).not.toBe('Viejo');

    const clave = claveDeCache('cafe', { fuente: 'imagen', huella: huellaDe(f) });
    expect(clave).not.toBe(huellaDe(f));
    expect(claveDeCache('accesorio', { fuente: 'imagen', huella: huellaDe(f) })).not.toBe(clave);
    const fila = (await query('SELECT resultado FROM ingreso_analisis WHERE huella = ? AND tipo = ?', [clave, 'cafe'])).rows[0];
    expect(JSON.parse(fila.resultado)).toMatchObject({ es_ficha_valida: true, departamento: 'Huila' });

    const otra = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(f);
    expect(otra.body.data).toMatchObject({ desdeCache: true, costoUsd: 0, valido: true });
    expect(otra.body.data.borrador).toEqual(r.body.data.borrador);
  });

  it('tope de fotos por día: al llegar al límite no lee más fotos, pero sí PDF, texto y caché', async () => {
    const { estadoDeFotos, limiteDeFotos } = await import('../../services/ingreso/lector.js');
    expect(limiteDeFotos({})).toBe(30);
    expect(limiteDeFotos({ INGRESO_FOTOS_POR_DIA: '12' })).toBe(12);
    expect(limiteDeFotos({ INGRESO_FOTOS_POR_DIA: '0' })).toBe(0);
    for (const malo of ['', ' ', 'muchas', '-3', '2.5']) expect(limiteDeFotos({ INGRESO_FOTOS_POR_DIA: malo })).toBe(30);

    const antes = process.env.INGRESO_FOTOS_POR_DIA;
    try {
      const { usadas } = await estadoDeFotos();
      expect(usadas).toBeGreaterThan(0); // las fotos leídas en las pruebas anteriores
      process.env.INGRESO_FOTOS_POR_DIA = String(usadas + 1); // queda una
      expect((await request(app).get('/api/ingreso/estado')).body.data.fotos).toEqual({ usadas, limite: usadas + 1, restantes: 1 });

      const ultima = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(60));
      expect(ultima.status).toBe(200);
      const fila = (await query('SELECT conversacion_id FROM asistente_consumo ORDER BY id DESC LIMIT 1')).rows[0];
      expect(fila.conversacion_id).toMatch(/^ingreso:imagen:[0-9a-f]{16}$/);

      const otra = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(61));
      expect(otra.status).toBe(429);
      expect(otra.body.error).toMatch(/fotos con IA de hoy/);

      // Sin fotos quedan el PDF, el texto y lo que ya se leyó (sale de la caché, sin llamar al modelo).
      const pdf = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'application/pdf').send(pdfDe([`${FICHA_PDF} Segunda bolsa.`]));
      expect(pdf.status).toBe(200);
      const texto = await request(app).post('/api/ingreso/leer?tipo=accesorio').send({ texto: 'Molino manual de acero, 25 g de capacidad.' });
      expect(texto.status).toBe(200);
      const repetida = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(60));
      expect(repetida.body.data.desdeCache).toBe(true);

      expect((await request(app).get('/api/ingreso/estado')).body.data.fotos).toMatchObject({ usadas: usadas + 1, restantes: 0 });
    } finally {
      if (antes === undefined) delete process.env.INGRESO_FOTOS_POR_DIA;
      else process.env.INGRESO_FOTOS_POR_DIA = antes;
    }
  }, CON_PDF);

  it('sin clave ni modelo simulado responde 503 sin llamar a nadie', async () => {
    const clave = process.env.ANTHROPIC_API_KEY;
    const falso = process.env.ASISTENTE_MODELO_FALSO;
    // Primero la clave: así ningún camino puede llegar a la API real.
    process.env.ANTHROPIC_API_KEY = '';
    process.env.ASISTENTE_MODELO_FALSO = '';
    try {
      const inicio = await consumos();
      const r = await request(app).post('/api/ingreso/leer?tipo=cafe').set('Content-Type', 'image/jpeg').send(foto(50));
      expect(r.status).toBe(503);
      expect(await consumos()).toBe(inicio);
      expect((await request(app).get('/api/ingreso/estado')).body.data.ia).toBe('sin_configurar');
    } finally {
      process.env.ASISTENTE_MODELO_FALSO = falso;
      if (clave === undefined) delete process.env.ANTHROPIC_API_KEY;
      else process.env.ANTHROPIC_API_KEY = clave;
    }
  });

  it('crea el producto con su ficha técnica y el movimiento de entrada', async () => {
    const r = await request(app).post('/api/ingreso/productos').send({
      category: 'cafe', name: 'Isnos Geisha Lavado', department: 'Huila', municipality: 'Isnos', variety: 'Geisha',
      altitude_min: 1750, altitude_max: 1900, sca_score: 88, notes_es: ['Jazmín'], notes_en: ['Jasmine'],
      process: 'Lavado', roast: 'Claro', price: 68000, cost: 30000, stock_quantity: 20, weight: 250,
    });
    expect(r.status).toBe(201);
    expect(r.body.data.slug).toBe('isnos-geisha-lavado');
    const p = (await query('SELECT * FROM products WHERE id = ?', [r.body.data.id])).rows[0];
    expect(p).toMatchObject({ origin: 'Isnos, Huila', variety: 'Geisha', altitude_min: 1750, sca_score: 88, stock_quantity: 20, is_active: 0 });
    const mov = (await query('SELECT quantity FROM inventory_movements WHERE product_id = ?', [p.id])).rows;
    expect(mov).toEqual([expect.objectContaining({ quantity: 20 })]);

    // El mismo nombre otra vez: id y slug distintos, sin chocar.
    const r2 = await request(app).post('/api/ingreso/productos').send({ category: 'cafe', name: 'Isnos Geisha Lavado', price: 68000 });
    expect(r2.body.data.slug).toBe('isnos-geisha-lavado-2');
  });

  it('no crea un producto con datos inválidos', async () => {
    const r = await request(app).post('/api/ingreso/productos').send({ category: 'cafe', name: '', price: 'mucho' });
    expect(r.status).toBe(422);
    expect(r.body.errores.length).toBeGreaterThanOrEqual(2);
    expect((await request(app).post('/api/ingreso/productos').send({ category: 'cafe', name: 'Gratis', price: 0 })).status).toBe(422);
  });

  it('sin foto queda oculto aunque pidan publicarlo', async () => {
    const sin = await request(app).post('/api/ingreso/productos').send({ category: 'accesorio', name: 'Molino manual C3', price: 250000, is_active: true });
    expect(sin.status).toBe(201);
    expect(sin.body.data.isActive).toBe(false);
    expect((await query('SELECT is_active FROM products WHERE id = ?', [sin.body.data.id])).rows[0].is_active).toBe(0);

    const con = await request(app).post('/api/ingreso/productos').send({
      category: 'accesorio', name: 'Molino manual C2', price: 200000, is_active: true, image_url: 'https://dobleyo.cafe/assets/img/molino.webp',
    });
    expect(con.body.data.isActive).toBe(true);
  });

  it('suma stock a uno que ya existe', async () => {
    const r = await request(app).post('/api/ingreso/reabastecer').send({ productId: 'tst-pitalito-sidra', cantidad: 6, costo: 25000 });
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ antes: 4, despues: 10 });
    const p = (await query('SELECT stock_quantity, cost FROM products WHERE id = ?', ['tst-pitalito-sidra'])).rows[0];
    expect(p).toMatchObject({ stock_quantity: 10, cost: 25000 });
    expect((await request(app).post('/api/ingreso/reabastecer').send({ productId: 'no-existe', cantidad: 1 })).status).toBe(404);
    expect((await request(app).post('/api/ingreso/reabastecer').send({ productId: 'tst-pitalito-sidra', cantidad: 0 })).status).toBe(422);
  });

  it('a un producto con presentaciones no le suma unidades sueltas', async () => {
    await query(`INSERT INTO products (id, name, category, origin, price, stock_quantity, is_active)
                 VALUES ('tst-nar-castillo', 'Nariño Castillo', 'cafe', 'La Unión, Nariño', 48000, 0, 1)`);
    await query(`INSERT INTO product_variants (product_id, size_label, price_cop, stock_quantity)
                 VALUES ('tst-nar-castillo', '250 g', 48000, 3), ('tst-nar-castillo', '500 g', 90000, 2)`);

    const par = await request(app).post('/api/ingreso/parecidos').send({ borrador: { category: 'cafe', name: 'Castillo Nariño', municipality: 'La Unión' } });
    expect(par.body.data.find((p) => p.id === 'tst-nar-castillo')).toMatchObject({ presentaciones: 2 });

    const r = await request(app).post('/api/ingreso/reabastecer').send({ productId: 'tst-nar-castillo', cantidad: 5 });
    expect(r.status).toBe(409);
    expect(r.body.error).toMatch(/presentaciones/);
    expect((await query("SELECT stock_quantity FROM products WHERE id = 'tst-nar-castillo'")).rows[0].stock_quantity).toBe(0);
    expect(Number((await query("SELECT COUNT(*) n FROM inventory_movements WHERE product_id = 'tst-nar-castillo'")).rows[0].n)).toBe(0);
  });
});
