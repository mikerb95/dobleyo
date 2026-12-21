// Lector de fichas: UNA llamada a Claude por ficha, con salida JSON fija.
//
// Para no gastar de más:
// - Sin chat ni herramientas: una petición, una respuesta.
// - La foto llega ya reducida desde el celular (lado mayor de 1.568 px).
// - Del PDF con texto se manda solo el texto; el PDF escaneado va como documento.
// - La misma ficha (misma huella SHA-256) no se paga dos veces: se guarda en
//   `ingreso_analisis` y se devuelve de ahí.
// - Comparte con el asistente del panel el registro de consumo y los topes
//   diarios de gasto (empresa y persona).

import { createHash } from 'crypto';
import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { logger } from '../../logger.js';
import { query } from '../../db.js';
import { MODELO, costoUsd, sumarUso, USO_CERO } from '../asistente/costo.js';
import * as consumo from '../asistente/consumo.js';
import * as topes from '../asistente/topes.js';
import { ESQUEMAS } from './esquemas.js';
import { SISTEMA, instruccion } from './prompt.js';
import { lectorFalso } from './falso.js';
import { borradorDesdeLectura, camposComoTexto } from './normalizar.js';

export class ErrorIngreso extends Error {
  constructor(status, mensaje) {
    super(mensaje);
    this.status = status;
  }
}

export const TIPOS = ['cafe', 'accesorio'];
export const IMAGENES = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_BYTES = 4 * 1024 * 1024; // Vercel corta el cuerpo en 4,5 MB
const MAX_PAGINAS_ESCANEADAS = 4;
const MAX_CARACTERES_TEXTO = 24_000;
const MIN_CARACTERES_PDF = 150; // menos que esto: PDF escaneado (solo imágenes)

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
    const r = await parser.getText();
    return { texto: String(r.text ?? '').replace(/\s+\n/g, '\n').trim(), paginas: Number(r.total ?? r.pages?.length ?? 0) };
  } finally {
    await parser.destroy();
  }
}

/**
 * Arma los bloques del mensaje a partir de lo que mandó el celular.
 * entrada: { contentType, buffer } (foto o PDF) | { texto } | { campos }
 */
export async function prepararMaterial(tipo, entrada) {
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
      throw new ErrorIngreso(422, 'No se pudo abrir el PDF. Pruebe con una foto de la ficha.');
    }
    if (pdf.texto.length >= MIN_CARACTERES_PDF) {
      if (pdf.texto.length > MAX_CARACTERES_TEXTO) {
        throw new ErrorIngreso(422, 'El PDF es muy largo para una ficha. Suba solo la página de la ficha técnica.');
      }
      return { fuente: 'pdf', huella, bloques: [{ type: 'text', text: `<documento>\n${pdf.texto}\n</documento>` }] };
    }
    if (pdf.paginas > MAX_PAGINAS_ESCANEADAS) {
      throw new ErrorIngreso(422, `El PDF tiene ${pdf.paginas} páginas escaneadas. Suba solo la página de la ficha o tómele una foto.`);
    }
    return {
      fuente: 'pdf',
      huella,
      bloques: [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buffer.toString('base64') } }],
    };
  }

  throw new ErrorIngreso(415, 'Ese tipo de archivo no se puede leer. Use una foto (JPG, PNG o WebP) o un PDF.');
}

let cliente = null;
function clienteApi() {
  cliente ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY, timeout: 90_000, maxRetries: 2 });
  return cliente;
}

async function llamarModelo(tipo, material, modo) {
  if (modo === 'falso') return lectorFalso(tipo);
  return clienteApi().beta.messages.parse({
    model: MODELO,
    max_tokens: 8000,
    system: [{ type: 'text', text: SISTEMA[tipo], cache_control: { type: 'ephemeral' } }],
    messages: [{ role: 'user', content: [...material.bloques, { type: 'text', text: instruccion(material.fuente) }] }],
    // Leer una ficha no pide razonar mucho: esfuerzo bajo, menos tokens.
    thinking: { type: 'adaptive' },
    output_config: { effort: 'low', format: betaZodOutputFormat(ESQUEMAS[tipo]) },
    // Si el modelo declina por un falso positivo de seguridad, la API
    // reintenta con otro modelo dentro de la misma llamada.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  });
}

async function desdeCache(huella, tipo) {
  const { rows } = await query('SELECT resultado FROM ingreso_analisis WHERE huella = ? AND tipo = ?', [huella, tipo]);
  if (!rows.length) return null;
  try {
    return JSON.parse(rows[0].resultado);
  } catch {
    return null;
  }
}

/**
 * Lee la ficha y devuelve el borrador del formulario:
 * { valido, aviso, borrador, dudosos, fuente, desdeCache, costoUsd }
 */
export async function leerFicha({ usuarioId, tipo, entrada }) {
  if (!TIPOS.includes(tipo)) throw new ErrorIngreso(400, 'Tipo de producto no válido.');
  const material = await prepararMaterial(tipo, entrada);

  const guardado = await desdeCache(material.huella, tipo);
  if (guardado) return { ...guardado, fuente: material.fuente, desdeCache: true, costoUsd: 0 };

  const modo = modoDelLector();
  if (!modo) throw new ErrorIngreso(503, 'La lectura con IA no está configurada todavía. Puede llenar el formulario a mano.');

  let restante;
  try {
    restante = await topes.restante(usuarioId);
  } catch (err) {
    logger.error({ err }, '[ingreso] No se pudo leer el tope de gasto');
    throw new ErrorIngreso(503, 'No se pudo verificar el tope de gasto de la IA. Intente más tarde o llene a mano.');
  }
  if (restante <= 0) throw new ErrorIngreso(429, 'Se alcanzó el tope de gasto de IA de hoy. Puede llenar el formulario a mano.');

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
    .registrar({ usuarioId, conversacionId: `ingreso:${material.huella.slice(0, 16)}`, modelo, usage: msg.usage })
    .catch((err) => logger.error({ err }, '[ingreso] No se pudo registrar el consumo'));

  if (msg.stop_reason === 'refusal') throw new ErrorIngreso(422, 'La IA no pudo procesar este material. Llene el formulario a mano.');
  if (msg.stop_reason === 'max_tokens' || !msg.parsed_output) {
    throw new ErrorIngreso(502, 'La respuesta de la IA llegó incompleta. Intente de nuevo.');
  }

  const lectura = msg.parsed_output;
  const resultado = lectura.es_ficha_valida
    ? { valido: true, aviso: lectura.aviso ?? null, ...borradorDesdeLectura(tipo, lectura) }
    : { valido: false, aviso: lectura.aviso || 'Eso no parece una ficha de este tipo de producto.', borrador: null, dudosos: [] };

  await query(
    `INSERT OR REPLACE INTO ingreso_analisis (huella, tipo, fuente, modelo, resultado, costo_usd, usuario_id)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [material.huella, tipo, material.fuente, modelo, JSON.stringify(resultado), costo, usuarioId],
  ).catch((err) => logger.warn({ err: err.message }, '[ingreso] No se pudo guardar la lectura en caché'));

  return { ...resultado, fuente: material.fuente, desdeCache: false, costoUsd: costo };
}
