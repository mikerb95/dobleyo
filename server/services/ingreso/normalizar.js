// Del resultado de la IA al borrador del formulario, y del formulario al
// producto que se guarda. Lo determinista (rangos, slugs, descripción final,
// validación) va aquí, en código, y no en el modelo.
//
// Módulo puro: se prueba sin red ni base de datos. El celular también lo
// importa (frasePendiente): no traiga aquí nada que solo exista en el servidor.

import { DEPARTAMENTOS, PROCESOS, TIPOS_ACCESORIO, TUESTES } from './listas.js';

// Raya larga (U+2014) y raya media (U+2013), armadas por código para que el
// archivo no contenga los caracteres que el estilo del proyecto prohíbe.
const RAYAS = `[${String.fromCharCode(0x2014)}${String.fromCharCode(0x2013)}]`;
const RAYA_ENTRE_NUMEROS = new RegExp(`(\\d)\\s*${RAYAS}\\s*(\\d)`, 'g');
const RAYA = new RegExp(`\\s*${RAYAS}\\s*`, 'g');

/** Texto limpio: sin rayas largas, sin espacios de sobra; null si queda vacío. */
export function limpio(valor, max = 2000) {
  if (valor == null) return null;
  const t = String(valor)
    .replace(RAYA_ENTRE_NUMEROS, '$1-$2')
    .replace(RAYA, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  return t ? t.slice(0, max) : null;
}

function enteroEn(valor, min, max) {
  const n = Number(valor);
  if (!Number.isFinite(n)) return null;
  const r = Math.round(n);
  return r >= min && r <= max ? r : null;
}

function numeroEn(valor, min, max) {
  const n = Number(valor);
  return Number.isFinite(n) && n >= min && n <= max ? Math.round(n * 100) / 100 : null;
}

const notas = (lista) =>
  (Array.isArray(lista) ? lista : [])
    .map((n) => limpio(n, 40))
    .filter(Boolean)
    .slice(0, 5);

/** "Pitalito, Huila", "Huila" o null. */
export function origenDe(municipio, departamento) {
  return [limpio(municipio, 80), limpio(departamento, 40)].filter(Boolean).join(', ') || null;
}

// Nombre del campo en la respuesta de la IA → nombre en el formulario.
const CAMPO_FORM = {
  departamento: 'department', municipio: 'municipality', finca: 'farm', productor: 'producer',
  variedad: 'variety', proceso: 'process', altitud_min: 'altitude_min', altitud_max: 'altitude_max',
  tueste: 'roast', puntaje_sca: 'sca_score', notas_es: 'notes_es', notas_en: 'notes_en',
  peso_gramos: 'weight', nombre: 'name', nombre_en: 'name_en', descripcion_es: 'description',
  descripcion_en: 'description_en', meta_descripcion: 'meta_description', tipo: 'subcategory',
  marca: 'brand', modelo: 'model', material: 'material', capacidad: 'capacity', dimensiones: 'dimensions',
};

/**
 * Convierte la lectura de la IA en el borrador del formulario. Valores fuera
 * de rango o de lista se descartan (quedan vacíos para que la persona los
 * llene) en vez de pasar tal cual.
 */
export function borradorDesdeLectura(tipo, l) {
  const dudosos = [...new Set((l.dudosos ?? []).map((c) => CAMPO_FORM[c]).filter(Boolean))];
  const comun = {
    category: tipo === 'accesorio' ? 'accesorio' : 'cafe',
    name: limpio(l.nombre, 160),
    name_en: limpio(l.nombre_en, 160),
    description: limpio(l.descripcion_es, 1200),
    description_en: limpio(l.descripcion_en, 1200),
    meta_description: limpio(l.meta_descripcion, 160),
    weight: enteroEn(l.peso_gramos, 1, 50_000),
  };

  if (tipo === 'accesorio') {
    return {
      borrador: {
        ...comun,
        subcategory: TIPOS_ACCESORIO[l.tipo] ? l.tipo : 'otro',
        brand: limpio(l.marca, 80),
        model: limpio(l.modelo, 80),
        material: limpio(l.material, 120),
        capacity: limpio(l.capacidad, 40),
        dimensions: limpio(l.dimensiones, 100),
      },
      dudosos,
    };
  }

  let altMin = enteroEn(l.altitud_min, 200, 4000);
  let altMax = enteroEn(l.altitud_max, 200, 4000) ?? altMin;
  if (altMin == null) altMin = altMax;
  if (altMin != null && altMax != null && altMin > altMax) [altMin, altMax] = [altMax, altMin];

  const proceso = PROCESOS.includes(l.proceso) ? l.proceso : null;
  return {
    borrador: {
      ...comun,
      department: DEPARTAMENTOS.includes(l.departamento) ? l.departamento : null,
      municipality: limpio(l.municipio, 80),
      farm: limpio(l.finca, 120),
      producer: limpio(l.productor, 120),
      variety: limpio(l.variedad, 120),
      // "Otro" no le dice nada al cliente: se muestra el detalle de la ficha.
      process: proceso === 'Otro' ? limpio(l.proceso_detalle, 80) : proceso,
      process_detail: proceso === 'Otro' ? null : limpio(l.proceso_detalle, 120),
      altitude_min: altMin,
      altitude_max: altMax,
      roast: TUESTES.includes(l.tueste) ? l.tueste : null,
      sca_score: numeroEn(l.puntaje_sca, 60, 100),
      notes_es: notas(l.notas_es),
      notes_en: notas(l.notas_en),
    },
    dudosos,
  };
}

/** Datos que la persona ya llenó, como texto para pedir solo la redacción. */
export function camposComoTexto(tipo, d) {
  const filas = tipo === 'accesorio'
    ? [
        ['Tipo', TIPOS_ACCESORIO[d.subcategory] ?? d.subcategory], ['Marca', d.brand], ['Modelo', d.model],
        ['Material', d.material], ['Capacidad', d.capacity], ['Dimensiones', d.dimensions], ['Peso (g)', d.weight],
      ]
    : [
        ['Departamento', d.department], ['Municipio', d.municipality], ['Finca', d.farm], ['Productor', d.producer],
        ['Variedad', d.variety], ['Proceso', [d.process, d.process_detail].filter(Boolean).join(', ')],
        ['Altitud (msnm)', [d.altitude_min, d.altitude_max].filter(Boolean).join(' a ')],
        ['Tueste', d.roast], ['Puntaje SCA', d.sca_score],
        ['Notas', Array.isArray(d.notes_es) ? d.notes_es.join(', ') : d.notes_es], ['Peso (g)', d.weight],
      ];
  if (d.name) filas.unshift(['Nombre', d.name]);
  return filas
    .map(([k, v]) => [k, limpio(v, 300)])
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
}

/** "1.700 a 1.850 msnm" o "1.800 msnm". */
export function altitudTexto(min, max) {
  const f = (n) => Number(n).toLocaleString('es-CO');
  if (min == null && max == null) return null;
  if (min == null || max == null || min === max) return `${f(min ?? max)} msnm`;
  return `${f(min)} a ${f(max)} msnm`;
}

/**
 * Frase con los datos técnicos del accesorio que no tienen columna propia
 * (modelo, capacidad, material) y que la descripción todavía no menciona.
 * El celular la muestra debajo de la descripción ANTES de guardar, para que
 * lo guardado sea lo que la persona vio. null si no falta nada.
 *
 * En el café no se agrega nada: el detalle del proceso sirve para redactar,
 * y si debe verse, lo menciona la descripción.
 */
export function frasePendiente(d) {
  if (d?.category !== 'accesorio') return null;
  const texto = (limpio(d.description, 1200) ?? '').toLowerCase();
  const datos = [
    ['Modelo', limpio(d.model, 80)],
    ['Capacidad', limpio(d.capacity, 40)],
    ['Material', limpio(d.material, 120)],
  ].filter(([, v]) => v && !texto.includes(v.toLowerCase()));
  return datos.length ? `${datos.map(([k, v]) => `${k}: ${v}`).join('. ')}.` : null;
}

/** Descripción que se guarda: la revisada más la frase pendiente, si la hay. */
export function descripcionFinal(d) {
  return [limpio(d.description, 1200), frasePendiente(d)].filter(Boolean).join(' ') || null;
}

/** Slug sin acentos para la URL pública. */
export function slugDe(texto) {
  return String(texto ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 70) || null;
}

const entero = (v) => (v === '' || v == null ? null : Number(v));

/**
 * Valida el formulario antes de guardar. Devuelve { errores, producto }:
 * errores es una lista de textos para la persona (vacía si todo está bien).
 */
export function validarProducto(d) {
  const errores = [];
  const category = d?.category === 'accesorio' ? 'accesorio' : d?.category === 'cafe' ? 'cafe' : null;
  if (!category) errores.push('Elija si es café o accesorio.');

  const name = limpio(d?.name, 160);
  if (!name) errores.push('Escriba el nombre del producto.');

  const price = entero(d?.price);
  if (!Number.isInteger(price) || price < 1) errores.push('Escriba el precio de venta en pesos, mayor que cero y sin puntos ni decimales.');
  else if (price > 20_000_000) errores.push('Revise el precio: parece demasiado alto.');

  const cost = entero(d?.cost);
  if (cost != null && (!Number.isInteger(cost) || cost < 0)) errores.push('El costo debe ser un número entero de pesos.');

  const stock = entero(d?.stock_quantity) ?? 0;
  if (!Number.isInteger(stock) || stock < 0 || stock > 100_000) errores.push('La cantidad que ingresa debe ser un número entero entre 0 y 100.000.');

  const stockMin = entero(d?.stock_min) ?? 0;
  if (!Number.isInteger(stockMin) || stockMin < 0) errores.push('El stock mínimo debe ser un número entero.');

  const weight = d?.weight === '' || d?.weight == null ? null : enteroEn(d.weight, 1, 50_000);
  if (d?.weight !== '' && d?.weight != null && weight == null) errores.push('Revise el peso en gramos.');

  let altMin = d?.altitude_min === '' || d?.altitude_min == null ? null : enteroEn(d.altitude_min, 200, 4000);
  let altMax = d?.altitude_max === '' || d?.altitude_max == null ? null : enteroEn(d.altitude_max, 200, 4000);
  if ((d?.altitude_min && altMin == null) || (d?.altitude_max && altMax == null)) errores.push('La altitud debe estar entre 200 y 4.000 msnm.');
  if (altMin == null) altMin = altMax;
  if (altMax == null) altMax = altMin;
  if (altMin != null && altMin > altMax) [altMin, altMax] = [altMax, altMin];

  const sca = d?.sca_score === '' || d?.sca_score == null ? null : numeroEn(d.sca_score, 60, 100);
  if (d?.sca_score !== '' && d?.sca_score != null && sca == null) errores.push('El puntaje SCA debe estar entre 60 y 100.');

  const notesEs = notas(d?.notes_es);
  const notesEn = notas(d?.notes_en);

  const esCafe = category === 'cafe';
  const department = esCafe ? limpio(d?.department, 40) : null;
  const imageUrl = /^https:\/\//.test(String(d?.image_url ?? '')) ? String(d.image_url).slice(0, 500) : null;
  const producto = {
    category,
    name,
    name_en: limpio(d?.name_en, 160),
    description: descripcionFinal({ ...d, category }),
    description_en: limpio(d?.description_en, 1200),
    meta_description: limpio(d?.meta_description, 160),
    price,
    cost,
    stock_quantity: stock,
    stock_min: stockMin,
    weight,
    // Sin foto no se publica: la tienda no tiene imagen de respaldo y el
    // producto saldría roto. Se activa desde Productos al ponerle la foto.
    is_active: d?.is_active && imageUrl ? 1 : 0,
    image_url: imageUrl,
    // Café
    origin: esCafe ? origenDe(d?.municipality, department) : null,
    subcategory: esCafe ? department : (TIPOS_ACCESORIO[d?.subcategory] ? d.subcategory : 'otro'),
    process: esCafe ? limpio(d?.process, 80) : null,
    roast: esCafe ? limpio(d?.roast, 40) : null,
    variety: esCafe ? limpio(d?.variety, 120) : null,
    altitude_min: esCafe ? altMin : null,
    altitude_max: esCafe ? altMax : null,
    producer: esCafe ? limpio(d?.producer, 120) : null,
    farm: esCafe ? limpio(d?.farm, 120) : null,
    sca_score: esCafe ? sca : null,
    tasting_notes: esCafe && (notesEs.length || notesEn.length) ? JSON.stringify({ es: notesEs, en: notesEn }) : null,
    // Accesorio
    brand: esCafe ? null : limpio(d?.brand, 80),
    dimensions: esCafe ? null : limpio(d?.dimensions, 100),
  };
  return { errores, producto };
}
