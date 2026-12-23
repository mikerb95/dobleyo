// Lector de fichas: UNA llamada a Claude por ficha, con salida JSON fija.
//
// Para no gastar de más:
// - Sin chat ni herramientas: una petición, una respuesta.
// - La foto llega ya reducida desde el celular (lado mayor de 1.568 px).
// - Del PDF con texto se manda solo el texto; el PDF escaneado va como documento.
// - La misma ficha (misma huella SHA-256) no se paga dos veces: se guarda en
//   `ingreso_analisis` la lectura cruda del modelo y se vuelve a normalizar al
//   leerla. La clave incluye la versión de las instrucciones y del esquema:
//   si cambian, la ficha se vuelve a leer.
// - El gasto se registra ANTES de validar la respuesta: una respuesta cortada
//   o rechazada también se cobró y cuenta para el tope.
// - Comparte con el asistente del panel el registro de consumo y los topes
//   diarios de gasto (empresa y persona).
// - Además, tope de lecturas con FOTO por día para toda la empresa
//   (INGRESO_FOTOS_POR_DIA, 30 por defecto). Se cuentan en el mismo registro
//   de consumo: las llamadas de fotos llevan el id `ingreso:imagen:<huella>`.
//
// Las facturas de proveedor (tipo "factura") pasan por el mismo camino: una
// llamada por factura, misma caché (en su propia tabla), mismos topes. El XML
// de la factura electrónica (o su .zip) se lee sin IA, en facturaXml.js.

import { createHash } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { logger } from '../../logger.js';
import { query } from '../../db.js';
import { MODELO, costoUsd, sumarUso, USO_CERO } from '../asistente/costo.js';
import * as consumo from '../asistente/consumo.js';
import { hoy } from '../asistente/herramientas/comun.js';
import * as topes from '../asistente/topes.js';
import { ESQUEMAS, FacturaProveedor } from './esquemas.js';
import { SISTEMA, instruccion, instruccionFactura } from './prompt.js';
import { lectorFalso } from './falso.js';
import { borradorDesdeLectura, camposComoTexto } from './normalizar.js';
import { borradorFactura } from './normalizarFactura.js';
import { ErrorFacturaXml, facturaDesdeXml, xmlDelZip } from './facturaXml.js';

export class ErrorIngreso extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

export const TIPOS = ['cafe', 'accesorio'];
export const IMAGENES = ['image/jpeg', 'image/png', 'image/webp'];
// Factura electrónica: el XML o el .zip que manda el proveedor (solo facturas).
export const XMLS = ['application/xml', 'text/xml'];
export const ZIPS = ['application/zip', 'application/x-zip-compressed'];
export const MAX_BYTES = 4 * 1024 * 1024; // Vercel corta el cuerpo en 4,5 MB
const MAX_PAGINAS_ESCANEADAS = 4;
const MAX_CARACTERES_TEXTO = 24_000;
const MIN_CARACTERES_PDF = 120; // menos letras y números que esto: PDF escaneado (solo imágenes)

const FOTOS_POR_DIA = 30;
const PREFIJO_FOTO = 'ingreso:imagen:';

/** Lecturas con foto permitidas por día en toda la empresa: INGRESO_FOTOS_POR_DIA o 30. */
export function limiteDeFotos(env = process.env) {
  const valor = String(env.INGRESO_FOTOS_POR_DIA ?? '').trim();
  const n = Number(valor);
  return valor !== '' && Number.isInteger(n) && n >= 0 ? n : FOTOS_POR_DIA;
}

/**
 * Fotos leídas con IA hoy (día de Colombia) en toda la empresa: { usadas, limite, restantes }.
 * Cuenta cada llamada al modelo con una foto, también las que salieron mal (se
 * cobraron). Una foto que sale de la caché no llama al modelo y no cuenta.
 * Lanza si no puede leer.
 */
export async function estadoDeFotos() {
  const limite = limiteDeFotos();
  const { rows } = await query(
    'SELECT COUNT(*) AS n FROM asistente_consumo WHERE dia = ? AND conversacion_id LIKE ?',
    [hoy(), `${PREFIJO_FOTO}%`],
  );
  const usadas = Number(rows[0]?.n) || 0;
  return { usadas, limite, restantes: Math.max(0, limite - usadas) };
}

/** 'real' con clave, 'falso' en pruebas (nunca en producción), o null. */
export function modoDelLector(env = process.env) {
  if (env.ASISTENTE_MODELO_FALSO === '1' && env.NODE_ENV !== 'production') return 'falso';
  return env.ANTHROPIC_API_KEY ? 'real' : null;
}

export function huellaDe(contenido) {
  return createHash('sha256').update(contenido).digest('hex');
}

/** Texto de un PDF y su número de páginas. */
async function leerPdf(buffer) {
  const { PDFParse } = await import('pdf-parse');
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    // Sin las marcas "-- 1 of 12 --" que pdf-parse pone entre páginas: en un
    // PDF escaneado largo sumaban más caracteres que el umbral y el PDF pasaba
    // por "con texto", y al modelo le llegaban solo esas marcas.
    const r = await parser.getText({ pageJoiner: '' });
    return { texto: String(r.text ?? '').replace(/\s+\n/g, '\n').trim(), paginas: Number(r.total ?? r.pages?.length ?? 0) };
  } finally {
    await parser.destroy();
  }
}

/** Letras y números de un texto (lo que cuenta para saber si un PDF trae texto). */
function caracteresUtiles(texto) {
  return (String(texto).match(/[\p{L}\p{N}]/gu) ?? []).length;
}

/**
 * Arma los bloques del mensaje a partir de lo que mandó el celular.
 * entrada: { contentType, buffer } (foto o PDF) | { texto } | { campos }
 * En facturas: foto, PDF, XML o .zip (estos dos sin bloques: se leen sin IA).
 */
export async function prepararMaterial(tipo, entrada) {
  const factura = tipo === 'factura';
  const que = factura ? 'la factura' : 'la ficha';
  if (factura && (entrada.campos || entrada.texto != null)) {
    throw new ErrorIngreso(400, 'Suba la foto, el PDF o el XML de la factura.');
  }
  if (entrada.campos) {
    const texto = camposComoTexto(tipo, entrada.campos);
    if (!texto) throw new ErrorIngreso(422, 'Llene al menos algunos datos antes de pedir los textos.');
    return { fuente: 'campos', huella: huellaDe(`campos\n${texto}`), bloques: [{ type: 'text', text: texto }] };
  }

  if (entrada.texto != null) {
    const texto = String(entrada.texto).trim();
    if (texto.length < 10) throw new ErrorIngreso(422, 'Escriba un poco más sobre el producto para poder leerlo.');
    if (texto.length > 4000) throw new ErrorIngreso(422, 'El texto es muy largo. Deje solo los datos del producto.');
    return { fuente: 'texto', huella: huellaDe(`texto\n${texto}`), bloques: [{ type: 'text', text: texto }] };
  }

  const { contentType, buffer } = entrada;
  if (!Buffer.isBuffer(buffer) || !buffer.length) throw new ErrorIngreso(400, 'No llegó ningún archivo.');
  if (buffer.length > MAX_BYTES) throw new ErrorIngreso(413, 'El archivo pesa más de 4 MB. Tome la foto de nuevo o suba un PDF más liviano.');
  const huella = huellaDe(buffer);

  if (factura && (XMLS.includes(contentType) || ZIPS.includes(contentType))) {
    let xml;
    try {
      xml = ZIPS.includes(contentType) ? xmlDelZip(buffer) : buffer.toString('utf8');
    } catch (err) {
      if (err instanceof ErrorFacturaXml) throw new ErrorIngreso(422, err.message);
      throw err;
    }
    return { fuente: 'xml', huella, xml };
  }

  if (IMAGENES.includes(contentType)) {
    return {
      fuente: 'imagen',
      huella,
      bloques: [{ type: 'image', source: { type: 'base64', media_type: contentType, data: buffer.toString('base64') } }],
    };
  }

  if (contentType === 'application/pdf') {
    let pdf;
    try {
      pdf = await leerPdf(buffer);
    } catch (err) {
      logger.warn({ err: err.message }, '[ingreso] PDF ilegible');
      throw new ErrorIngreso(422, `No se pudo abrir el PDF. Pruebe con una foto de ${que}.`);
    }
    if (caracteresUtiles(pdf.texto) >= MIN_CARACTERES_PDF) {
      if (pdf.texto.length > MAX_CARACTERES_TEXTO) {
        throw new ErrorIngreso(422, factura
          ? 'El PDF es muy largo para una factura. Suba solo las páginas de la factura.'
          : 'El PDF es muy largo para una ficha. Suba solo la página de la ficha técnica.');
      }
      return { fuente: 'pdf', huella, bloques: [{ type: 'text', text: `<documento>\n${pdf.texto}\n</documento>` }] };
    }
    if (pdf.paginas > MAX_PAGINAS_ESCANEADAS) {
      throw new ErrorIngreso(422, `El PDF tiene ${pdf.paginas} páginas escaneadas. Suba solo ${factura ? 'las páginas de la factura' : 'la página de la ficha'} o tómele una foto.`);
    }
    return {
      fuente: 'pdf',
      huella,
      bloques: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }],
    };
  }

  throw new ErrorIngreso(415, factura
    ? 'Ese tipo de archivo no se puede leer. Use una foto, un PDF, el XML de la factura electrónica o su .zip.'
    : 'Ese tipo de archivo no se puede leer. Use una foto (JPG, PNG o WebP) o un PDF.');
}

// Formato de salida por tipo (JSON Schema + validación con zod) y versión de
// lo que se le pide al modelo. Si cambia el prompt, el esquema o el modelo,
// cambia la versión y las lecturas guardadas dejan de servir.
const ESQUEMA = { ...ESQUEMAS, factura: FacturaProveedor };
const LECTURAS = [...TIPOS, 'factura'];
const FORMATOS = Object.fromEntries(LECTURAS.map((t) => [t, betaZodOutputFormat(ESQUEMA[t])]));
const VERSIONES = Object.fromEntries(
  LECTURAS.map((t) => [t, huellaDe(JSON.stringify([MODELO, SISTEMA[t], FORMATOS[t].schema]))]),
);
// Las facturas tienen su propia tabla de caché: la de fichas solo acepta café y accesorio.
const TABLA_CACHE = { cafe: 'ingreso_analisis', accesorio: 'ingreso_analisis', factura: 'ingreso_facturas_analisis' };

const instruccionDe = (tipo, fuente) => (tipo === 'factura' ? instruccionFactura(fuente) : instruccion(fuente));

/** Clave de la caché: versión de las instrucciones + material. */
export function claveDeCache(tipo, material) {
  return huellaDe(`${VERSIONES[tipo]}\n${instruccionDe(tipo, material.fuente)}\n${material.huella}`);
}

let cliente = null;
function clienteApi() {
  cliente ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 90_000, maxRetries: 2 });
  return cliente;
}

// `create` y no `parse`: `parse` valida dentro del SDK y lanza un error antes
// de que se pueda registrar el gasto. Aquí se registra primero y se valida
// después con el mismo esquema (FORMATOS[tipo].parse).
async function llamarModelo(tipo, material, modo) {
  if (modo === 'falso') return lectorFalso(tipo);
  return clienteApi().beta.messages.create({
    model: MODELO,
    max_tokens: 8000,
    system: [{ type: 'text', text: SISTEMA[tipo], cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [...material.bloques, { type: 'text', text: instruccionDe(tipo, material.fuente) }] }],
    // Leer una ficha no pide razonar mucho: esfuerzo bajo, menos tokens.
    thinking: { type: 'adaptive' },
    output_config: { effort: 'low', format: FORMATOS[tipo] },
    // Salida estructurada (la misma cabecera que agrega `parse`) y, si el
    // modelo declina por un falso positivo de seguridad, la API reintenta con
    // otro modelo dentro de la misma llamada.
    betas: ['structured-outputs-2025-12-15', 'server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  });
}

/** Lectura cruda guardada (validada otra vez con el esquema), o null. */
async function desdeCache(clave, tipo) {
  const { rows } = tipo === 'factura'
    ? await query('SELECT resultado FROM ingreso_facturas_analisis WHERE huella = ?', [clave])
    : await query('SELECT resultado FROM ingreso_analisis WHERE huella = ? AND tipo = ?', [clave, tipo]);
  if (!rows.length) return null;
  try {
    const r = ESQUEMA[tipo].safeParse(JSON.parse(rows[0].resultado));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** De la lectura del modelo a lo que recibe el celular. */
function resultadoDe(tipo, lectura) {
  return lectura.es_ficha_valida
    ? { valido: true, aviso: lectura.aviso ?? null, ...borradorDesdeLectura(tipo, lectura) }
    : { valido: false, aviso: lectura.aviso || 'Eso no parece una ficha de este tipo de producto.', borrador: null, dudosos: [] };
}

/**
 * Lectura con el modelo (o desde la caché), con los topes de fotos y de gasto:
 * { lectura, desdeCache, costo }. La comparten fichas y facturas.
 */
async function leerConIa(tipo, material, usuarioId) {
  const clave = claveDeCache(tipo, material);
  const sobre = tipo === 'factura' ? 'escriba los datos en Finanzas' : 'llene el formulario a mano';

  const guardada = await desdeCache(clave, tipo);
  if (guardada) return { lectura: guardada, desdeCache: true, costo: 0 };

  const modo = modoDelLector();
  if (!modo) {
    throw new ErrorIngreso(503, tipo === 'factura'
      ? 'La lectura con IA no está configurada todavía. Suba el XML de la factura electrónica: se lee sin IA.'
      : 'La lectura con IA no está configurada todavía. Puede llenar el formulario a mano.');
  }

  if (material.fuente === 'imagen') {
    let fotos;
    try {
      fotos = await estadoDeFotos();
    } catch (err) {
      logger.error({ err }, '[ingreso] No se pudo contar las fotos de hoy');
      throw new ErrorIngreso(503, tipo === 'factura'
        ? 'No se pudo verificar el límite de fotos de hoy. Intente más tarde o suba el PDF o el XML de la factura.'
        : 'No se pudo verificar el límite de fotos de hoy. Intente más tarde, escriba los datos o llene a mano.');
    }
    if (fotos.restantes <= 0) {
      throw new ErrorIngreso(429, tipo === 'factura'
        ? `Ya se usaron las ${fotos.limite} fotos con IA de hoy. Puede subir el PDF o el XML de la factura. Mañana vuelven a estar disponibles.`
        : `Ya se usaron las ${fotos.limite} fotos con IA de hoy. Puede escribir o dictar los datos, subir un PDF o llenar a mano. Mañana vuelven a estar disponibles.`);
    }
  }

  let restante;
  try {
    restante = await topes.restante(usuarioId);
  } catch (err) {
    logger.error({ err }, '[ingreso] No se pudo leer el tope de gasto');
    throw new ErrorIngreso(503, `No se pudo verificar el tope de gasto de la IA. Intente más tarde o ${sobre}.`);
  }
  if (restante <= 0) {
    throw new ErrorIngreso(429, tipo === 'factura'
      ? 'Se alcanzó el tope de gasto de IA de hoy. Puede subir el XML de la factura electrónica, que se lee sin IA.'
      : 'Se alcanzó el tope de gasto de IA de hoy. Puede llenar el formulario a mano.');
  }

  let msg;
  try {
    msg = await llamarModelo(tipo, material, modo);
  } catch (err) {
    if (err instanceof Anthropic.APIError || err instanceof Anthropic.AnthropicError) {
      logger.error({ err: err.message, status: err.status }, '[ingreso] Falló la llamada al modelo');
      throw new ErrorIngreso(502, 'La IA no respondió bien esta vez. Intente de nuevo en un momento.');
    }
    throw err;
  }

  const uso = sumarUso(USO_CERO, msg.usage);
  const modelo = msg.model ?? MODELO;
  const costo = costoUsd(uso, modelo);
  await consumo
    .registrar({ usuarioId, conversacionId: `ingreso:${material.fuente}:${material.huella.slice(0, 16)}`, modelo, usage: msg.usage })
    .catch((err) => logger.error({ err }, '[ingreso] No se pudo registrar el consumo'));

  const incompleta = 'La respuesta de la IA llegó incompleta. Intente de nuevo.';
  if (msg.stop_reason === 'refusal') throw new ErrorIngreso(422, `La IA no pudo procesar este material. ${sobre[0].toUpperCase()}${sobre.slice(1)}.`);
  if (msg.stop_reason === 'max_tokens') {
    throw new ErrorIngreso(502, tipo === 'factura'
      ? 'La factura es muy larga para leerla de una vez. Suba el XML de la factura electrónica o regístrela en Finanzas.'
      : incompleta);
  }

  let lectura;
  try {
    const texto = (msg.content ?? []).find((b) => b.type === 'text')?.text ?? '';
    lectura = FORMATOS[tipo].parse(texto);
  } catch (err) {
    logger.warn({ err: err.message, stop: msg.stop_reason }, '[ingreso] La respuesta no cumple el esquema');
    throw new ErrorIngreso(502, incompleta);
  }

  const guardar = tipo === 'factura'
    ? query(
      `INSERT OR REPLACE INTO ingreso_facturas_analisis (huella, fuente, modelo, resultado, costo_usd, usuario_id)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [clave, material.fuente, modelo, JSON.stringify(lectura), costo, usuarioId],
    )
    : query(
      `INSERT OR REPLACE INTO ingreso_analisis (huella, tipo, fuente, modelo, resultado, costo_usd, usuario_id)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [clave, tipo, material.fuente, modelo, JSON.stringify(lectura), costo, usuarioId],
    );
  await guardar.catch((err) => logger.warn({ err: err.message }, '[ingreso] No se pudo guardar la lectura en caché'));

  return { lectura, desdeCache: false, costo };
}

/**
 * Lee la ficha y devuelve el borrador del formulario:
 * { valido, aviso, borrador, dudosos, fuente, desdeCache, costoUsd }
 */
export async function leerFicha({ usuarioId, tipo, entrada }) {
  if (!TIPOS.includes(tipo)) throw new ErrorIngreso(400, 'Tipo de producto no válido.');
  const material = await prepararMaterial(tipo, entrada);
  const r = await leerConIa(tipo, material, usuarioId);
  return { ...resultadoDe(tipo, r.lectura), fuente: material.fuente, desdeCache: r.desdeCache, costoUsd: r.costo };
}

/** De la lectura de una factura (IA o XML) a lo que recibe el celular. */
function resultadoFactura(lectura) {
  if (!lectura.es_factura_valida) {
    return { valido: false, aviso: lectura.aviso || 'Eso no parece una factura de compra.', factura: null };
  }
  const factura = borradorFactura(lectura);
  if (!factura.lineas.length) {
    return { valido: false, aviso: 'No se encontraron productos en la factura. Revise que se vea completa.', factura: null };
  }
  return { valido: true, aviso: lectura.aviso ?? null, factura };
}

/**
 * Lee una factura de proveedor: el XML o el .zip sin IA; la foto o el PDF con
 * una llamada al modelo. { valido, aviso, factura, fuente, desdeCache, costoUsd }
 */
export async function leerFactura({ usuarioId, entrada }) {
  const material = await prepararMaterial('factura', entrada);
  if (material.fuente === 'xml') {
    let lectura;
    try {
      lectura = facturaDesdeXml(material.xml);
    } catch (err) {
      if (err instanceof ErrorFacturaXml) throw new ErrorIngreso(422, err.message);
      throw err;
    }
    return { ...resultadoFactura(lectura), fuente: 'xml', desdeCache: false, costoUsd: 0 };
  }
  const r = await leerConIa('factura', material, usuarioId);
  return { ...resultadoFactura(r.lectura), fuente: material.fuente, desdeCache: r.desdeCache, costoUsd: r.costo };
}
