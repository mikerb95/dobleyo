// API de la app de ingreso de productos (/admin/ingreso). Solo admin.
//
//   GET  /api/ingreso/estado        si la lectura con IA está disponible hoy y cuántas fotos quedan
//   POST /api/ingreso/leer?tipo=    foto (image/jpeg|png|webp) o PDF en el cuerpo crudo,
//                                   o JSON { texto } | { campos } → borrador del formulario
//                                   tipo=factura: foto, PDF, XML o .zip de la factura de un
//                                   proveedor → borrador de la factura, sugerencias por línea
//                                   y si ya está registrada
//   POST /api/ingreso/parecidos     { borrador } → productos que ya existen y se parecen
//   POST /api/ingreso/productos     formulario revisado → crea el producto
//   POST /api/ingreso/reabastecer   { productId, cantidad, costo? } → suma stock
//   GET  /api/ingreso/factura/productos  productos que puede sumar una línea de factura
//   POST /api/ingreso/factura       factura revisada → Finanzas (por pagar) + inventario
//
// La foto y el PDF llegan como cuerpo binario, no en JSON: así no pasan por el
// límite de 100 KB de express.json() ni engordan un 33 % en base64.

import express, { Router } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { authenticateToken, requireRole } from '../auth.js';
import { logger } from '../logger.js';
import { MODELO } from '../services/asistente/costo.js';
import * as topes from '../services/asistente/topes.js';
import { hoy } from '../services/asistente/herramientas/comun.js';
import {
  ErrorIngreso, IMAGENES, MAX_BYTES, TIPOS, XMLS, ZIPS, estadoDeFotos, leerFactura, leerFicha, modoDelLector,
} from '../services/ingreso/lector.js';
import { validarProducto } from '../services/ingreso/normalizar.js';
import { validarFactura } from '../services/ingreso/normalizarFactura.js';
import { guardarFactura, productosParaFactura, sugerencias, yaRegistrada } from '../services/ingreso/facturas.js';
import { buscarParecidos, crearProducto, sumarStock } from '../services/ingreso/productos.js';

export const ingresoRouter = Router();

ingresoRouter.use(authenticateToken, requireRole('admin'));

const usuarioId = (req) => Number(req.user?.id) || 0;

// Cada lectura cuesta: freno adicional al limitador global.
const limiteLecturas = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  skip: () => process.env.NODE_ENV === 'test',
  keyGenerator: (req) => (req.user?.id != null ? `u:${req.user.id}` : ipKeyGenerator(req.ip)),
  message: { success: false, error: 'Demasiadas lecturas seguidas. Espere un minuto.' },
});

const cuerpoBinario = express.raw({ type: [...IMAGENES, 'application/pdf', ...XMLS, ...ZIPS], limit: MAX_BYTES });

function responderError(res, err, contexto) {
  if (err instanceof ErrorIngreso) return res.status(err.status).json({ success: false, error: err.message });
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ success: false, error: 'El archivo pesa más de 4 MB. Tome la foto de nuevo o suba un PDF más liviano.' });
  }
  logger.error({ err }, `[ingreso] ${contexto}`);
  return res.status(500).json({ success: false, error: 'Error interno del servidor' });
}

ingresoRouter.get('/estado', async (req, res) => {
  const modo = modoDelLector();
  let hoy = null;
  let fotos = null;
  try {
    hoy = await topes.estadoDeHoy(usuarioId(req));
  } catch (err) {
    logger.warn({ err: err.message }, '[ingreso] No se pudo leer el tope');
  }
  try {
    fotos = await estadoDeFotos();
  } catch (err) {
    logger.warn({ err: err.message }, '[ingreso] No se pudo contar las fotos de hoy');
  }
  res.json({
    success: true,
    data: {
      ia: modo ? (hoy && !hoy.agotado ? 'disponible' : 'agotada') : 'sin_configurar',
      simulada: modo === 'falso',
      modelo: MODELO,
      restanteUsd: hoy?.restanteUsd ?? null,
      // Fotos con IA de hoy para toda la empresa: { usadas, limite, restantes }.
      fotos,
    },
  });
});

ingresoRouter.post('/leer', limiteLecturas, cuerpoBinario, async (req, res) => {
  try {
    const tipo = String(req.query.tipo ?? '');
    if (!TIPOS.includes(tipo) && tipo !== 'factura') throw new ErrorIngreso(400, 'Indique si es café, accesorio o una factura.');

    const contentType = String(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (tipo === 'factura') {
      if (!Buffer.isBuffer(req.body)) throw new ErrorIngreso(400, 'Suba la foto, el PDF o el XML de la factura.');
      const r = await leerFactura({ usuarioId: usuarioId(req), entrada: { contentType, buffer: req.body } });
      if (!r.valido) return res.json({ success: true, data: r });
      const [registrada, sug] = await Promise.all([
        yaRegistrada({ nit: r.factura.nit, numero: r.factura.numero, cufe: r.factura.cufe }),
        sugerencias(r.factura.lineas, r.factura.nit),
      ]);
      return res.json({
        success: true,
        data: { ...r, yaRegistrada: registrada, proveedor: sug.proveedor, productos: sug.productos, sugerencias: sug.porLinea },
      });
    }
    let entrada;
    if (Buffer.isBuffer(req.body)) {
      entrada = { contentType, buffer: req.body };
    } else if (req.body && typeof req.body === 'object' && req.body.campos && typeof req.body.campos === 'object') {
      entrada = { campos: req.body.campos };
    } else if (req.body && typeof req.body.texto === 'string') {
      entrada = { texto: req.body.texto };
    } else {
      throw new ErrorIngreso(400, 'No llegó ninguna foto, archivo ni texto.');
    }

    const data = await leerFicha({ usuarioId: usuarioId(req), tipo, entrada });
    res.json({ success: true, data });
  } catch (err) {
    responderError(res, err, 'leer');
  }
});

ingresoRouter.post('/parecidos', async (req, res) => {
  try {
    const borrador = req.body?.borrador;
    if (!borrador || typeof borrador !== 'object') throw new ErrorIngreso(400, 'Falta el borrador del producto.');
    res.json({ success: true, data: await buscarParecidos(borrador) });
  } catch (err) {
    responderError(res, err, 'parecidos');
  }
});

ingresoRouter.post('/productos', async (req, res) => {
  try {
    const { errores, producto } = validarProducto(req.body ?? {});
    if (errores.length) return res.status(422).json({ success: false, error: errores[0], errores });
    const creado = await crearProducto(producto, usuarioId(req));
    res.status(201).json({ success: true, data: { ...creado, name: producto.name, isActive: producto.is_active === 1 } });
  } catch (err) {
    responderError(res, err, 'crear producto');
  }
});

ingresoRouter.post('/reabastecer', async (req, res) => {
  try {
    const productId = String(req.body?.productId ?? '').trim();
    const cantidad = Number(req.body?.cantidad);
    const costoCrudo = req.body?.costo;
    const costo = costoCrudo === '' || costoCrudo == null ? null : Number(costoCrudo);
    if (!productId) throw new ErrorIngreso(400, 'Falta el producto.');
    if (!Number.isInteger(cantidad) || cantidad < 1 || cantidad > 100_000) {
      throw new ErrorIngreso(422, 'La cantidad debe ser un número entero mayor que cero.');
    }
    if (costo != null && (!Number.isInteger(costo) || costo < 0)) {
      throw new ErrorIngreso(422, 'El costo debe ser un número entero de pesos.');
    }
    const r = await sumarStock({ productId, cantidad, costo }, usuarioId(req));
    if (!r) throw new ErrorIngreso(404, 'Ese producto ya no existe.');
    if (r.conPresentaciones) {
      throw new ErrorIngreso(409, 'Este producto se vende por presentaciones (250 g, 500 g...). Sume las unidades a cada presentación desde Productos en el panel.');
    }
    res.json({ success: true, data: r });
  } catch (err) {
    responderError(res, err, 'reabastecer');
  }
});

ingresoRouter.get('/factura/productos', async (req, res) => {
  try {
    res.json({ success: true, data: await productosParaFactura() });
  } catch (err) {
    responderError(res, err, 'productos para factura');
  }
});

ingresoRouter.post('/factura', async (req, res) => {
  try {
    const { errores, factura } = validarFactura(req.body ?? {}, hoy());
    if (errores.length) return res.status(422).json({ success: false, error: errores[0], errores });
    const r = await guardarFactura(factura, usuarioId(req));
    res.status(201).json({ success: true, data: r });
  } catch (err) {
    responderError(res, err, 'guardar factura');
  }
});

// Errores de express.raw (archivo muy pesado, cuerpo cortado) llegan aquí.
ingresoRouter.use((err, req, res, _next) => responderError(res, err, 'cuerpo de la petición'));
