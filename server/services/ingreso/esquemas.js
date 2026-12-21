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

export const DEPARTAMENTOS = [
  'Antioquia', 'Boyacá', 'Caldas', 'Caquetá', 'Casanare', 'Cauca', 'Cesar',
  'Cundinamarca', 'Huila', 'La Guajira', 'Magdalena', 'Meta', 'Nariño',
  'Norte de Santander', 'Putumayo', 'Quindío', 'Risaralda', 'Santander',
  'Tolima', 'Valle del Cauca',
];

export const PROCESOS = ['Lavado', 'Natural', 'Honey', 'Anaeróbico', 'Otro'];
export const TUESTES = ['Claro', 'Medio', 'Oscuro'];

export const TIPOS_ACCESORIO = {
  prensa: 'Prensa francesa',
  chemex: 'Chemex',
  goteo: 'Gotero (V60, Kalita)',
  aeropress: 'AeroPress',
  moka: 'Cafetera moka',
  sifon: 'Sifón',
  molino: 'Molino',
  filtros: 'Filtros',
  balanza: 'Balanza',
  hervidor: 'Hervidor',
  taza: 'Taza o pocillo',
  termo: 'Termo o vaso',
  otro: 'Otro',
};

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
