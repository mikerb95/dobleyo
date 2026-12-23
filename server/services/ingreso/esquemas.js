// Esquemas de lo que devuelve la IA al leer una ficha (salida JSON fija).
//
// Listas cerradas donde se puede: el modelo ELIGE en vez de redactar, lo que
// ahorra tokens de salida y deja los valores tal como los usa la tienda
// (proceso "Lavado", tueste "Medio", origen "Isnos, Huila").
//
// Todo dato que no esté en la ficha va en null: el modelo no inventa. Las
// descripciones sí las redacta, a partir de lo que encontró.
//
// Módulo puro (sin base de datos ni red).

import { z } from 'zod';

import { DEPARTAMENTOS, PROCESOS, TIPOS_ACCESORIO, TUESTES } from './listas.js';

export { DEPARTAMENTOS, PROCESOS, TIPOS_ACCESORIO, TUESTES };

const texto = () => z.string().nullable();
const entero = () => z.number().int().nullable();

/** Textos de tienda que se redactan en la misma llamada (sin pedir otra). */
const textosTienda = {
  nombre: z.string().describe('Nombre corto para la tienda, sin la palabra café ni el peso'),
  nombre_en: z.string(),
  descripcion_es: z.string().describe('2 o 3 frases para la tienda, tono cercano, sin inventar datos'),
  descripcion_en: z.string(),
  meta_descripcion: z.string().describe('Máximo 155 caracteres, en español'),
};

const control = {
  dudosos: z.array(z.string()).describe('Nombres de los campos que se leyeron con duda'),
  aviso: texto().describe('Problema con la imagen o el documento, en una frase; null si no hay'),
};

export const FichaCafe = z.object({
  es_ficha_valida: z.boolean().describe('false si no es una ficha o empaque de café'),
  departamento: z.enum(DEPARTAMENTOS).nullable(),
  municipio: texto(),
  finca: texto(),
  productor: texto(),
  variedad: texto(),
  proceso: z.enum(PROCESOS).nullable(),
  proceso_detalle: texto().describe('Ej.: honey rojo, fermentación 72 h'),
  altitud_min: entero().describe('msnm'),
  altitud_max: entero().describe('msnm; igual a altitud_min si hay una sola cifra'),
  tueste: z.enum(TUESTES).nullable(),
  puntaje_sca: z.number().nullable(),
  notas_es: z.array(z.string()).describe('Notas de cata, máximo 5'),
  notas_en: z.array(z.string()),
  peso_gramos: entero(),
  ...textosTienda,
  ...control,
});

export const FichaAccesorio = z.object({
  es_ficha_valida: z.boolean().describe('false si no es un accesorio de café, su caja o su ficha'),
  tipo: z.enum(Object.keys(TIPOS_ACCESORIO)),
  marca: texto(),
  modelo: texto(),
  material: texto(),
  capacidad: texto().describe('Ej.: 350 ml, 3 tazas'),
  dimensiones: texto().describe('Ej.: 10 x 10 x 18 cm'),
  peso_gramos: entero(),
  ...textosTienda,
  ...control,
});

export const ESQUEMAS = { cafe: FichaCafe, accesorio: FichaAccesorio };

// Factura de un proveedor con varios productos. Los valores van en pesos y
// antes de IVA: el costo de cada producto se guarda sin IVA. Las cuentas
// (subtotales que faltan, costo por unidad, totales) se hacen en código
// (normalizarFactura.js), no en el modelo.
const LineaFactura = z.object({
  descripcion: z.string(),
  codigo: texto().describe('Referencia o código del producto en la factura'),
  cantidad: z.number().nullable(),
  valor_unitario: z.number().nullable().describe('En pesos, antes de IVA'),
  subtotal: z.number().nullable().describe('Cantidad por valor unitario menos descuentos, antes de IVA'),
  iva_porcentaje: z.number().nullable().describe('19, 5 o 0'),
  dudosa: z.boolean().describe('true si algún dato de la línea se leyó con dificultad'),
});

export const FacturaProveedor = z.object({
  es_factura_valida: z.boolean().describe('false si no es una factura de compra de un proveedor'),
  proveedor_nombre: texto(),
  proveedor_nit: texto().describe('Tal como aparece, con el dígito de verificación si lo trae'),
  numero: texto().describe('Número de la factura con su prefijo'),
  fecha: texto().describe('Fecha de expedición, AAAA-MM-DD'),
  vencimiento: texto().describe('AAAA-MM-DD'),
  cufe: texto(),
  lineas: z.array(LineaFactura),
  subtotal: z.number().nullable().describe('Antes de IVA'),
  iva: z.number().nullable(),
  total: z.number().nullable().describe('Total a pagar'),
  dudosos: z.array(z.string()).describe('Campos del encabezado que se leyeron con duda'),
  aviso: texto().describe('Problema con la factura o la imagen, en una frase; null si no hay'),
});
