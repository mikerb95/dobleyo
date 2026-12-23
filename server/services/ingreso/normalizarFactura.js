// Facturas de proveedor: de la lectura (IA o XML) al borrador que revisa la
// persona, y del borrador revisado a lo que se guarda. Lo determinista va
// aquí: NIT, fechas, subtotales, IVA, costo por unidad y validación.
//
// Módulo puro: sin red ni base de datos. El celular también lo importa
// (costoUnitario, totalesDe): no traiga aquí nada que solo exista en el servidor.
//
// El costo de cada producto se guarda SIN IVA (decisión del usuario,
// 2026-12-23): el IVA de la compra se descuenta.

import { limpio } from './normalizar.js';

export const MAX_LINEAS = 80;
export const DESTINOS = ['producto', 'otro'];

const redondo = (n) => Math.round(n * 100) / 100;

function numero(v, min = 0, max = 1e12) {
  if (v === '' || v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? redondo(n) : null;
}

/** NIT sin puntos ni espacios: { nit, dv } (dv puede ser null). */
export function nitDe(texto) {
  const t = String(texto ?? '').trim();
  if (!t) return { nit: null, dv: null };
  const conGuion = t.match(/^([\d.\s]+)-\s*(\d)\s*$/);
  if (conGuion) return { nit: conGuion[1].replace(/\D/g, '') || null, dv: conGuion[2] };
  const digitos = t.replace(/\D/g, '');
  if (!digitos) return { nit: null, dv: null };
  // Diez cifras que empiezan por 8 o 9: NIT de empresa con el dígito de verificación pegado.
  if (digitos.length === 10 && /^[89]/.test(digitos)) return { nit: digitos.slice(0, 9), dv: digitos.slice(9) };
  return { nit: digitos, dv: null };
}

/** NIT como se muestra y se guarda: 900123456-7. */
export const nitTexto = ({ nit, dv }) => (nit ? (dv ? `${nit}-${dv}` : nit) : '');

/** AAAA-MM-DD válida (también acepta DD/MM/AAAA), o null. */
export function fechaISO(texto) {
  const t = String(texto ?? '').trim();
  let a;
  let m;
  let d;
  let r = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (r) [, a, m, d] = r;
  else if ((r = t.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/))) [, d, m, a] = r;
  else return null;
  const iso = `${a}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const f = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(f.getTime()) || f.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** IVA de una línea en pesos (con centavos). */
export const ivaDe = (subtotal, porcentaje) => redondo((Number(subtotal) || 0) * (Number(porcentaje) || 0) / 100);

/** Subtotal, IVA y total de las líneas (lo que suman, no lo que dice la factura). */
export function totalesDe(lineas) {
  let subtotal = 0;
  let iva = 0;
  for (const l of lineas ?? []) {
    subtotal += Number(l.subtotal) || 0;
    iva += ivaDe(l.subtotal, l.ivaPorcentaje);
  }
  return { subtotal: redondo(subtotal), iva: redondo(iva), total: redondo(subtotal + iva) };
}

/** Costo por unidad de tienda, sin IVA y en pesos enteros, o null. */
export function costoUnitario(subtotal, unidades) {
  const s = Number(subtotal);
  const u = Number(unidades);
  if (!(s >= 0) || !(u > 0)) return null;
  return Math.round(s / u);
}

// Campo del encabezado en la lectura → campo en el borrador.
const CAMPO = {
  proveedor_nombre: 'proveedor', proveedor_nit: 'nit', numero: 'numero',
  fecha: 'fecha', vencimiento: 'vencimiento', total: 'total',
};

/**
 * De la lectura (IA o XML) al borrador de la revisión:
 * { proveedor, nit, numero, fecha, vencimiento, cufe, total, lineas, dudosos }
 */
export function borradorFactura(l) {
  const { nit, dv } = nitDe(l.proveedor_nit);
  const lineas = (Array.isArray(l.lineas) ? l.lineas : []).slice(0, MAX_LINEAS).map((x, i) => {
    const cantidad = numero(x.cantidad, 0, 1e7);
    let valorUnitario = numero(x.valor_unitario);
    let subtotal = numero(x.subtotal);
    if (subtotal == null && cantidad && valorUnitario != null) subtotal = redondo(cantidad * valorUnitario);
    if (valorUnitario == null && cantidad && subtotal != null) valorUnitario = redondo(subtotal / cantidad);
    const iva = numero(x.iva_porcentaje, 0, 100);
    return {
      id: `l${i + 1}`,
      descripcion: limpio(x.descripcion, 255) ?? `Línea ${i + 1}`,
      codigo: limpio(x.codigo, 60),
      cantidad,
      valorUnitario,
      subtotal,
      ivaPorcentaje: iva,
      // Faltan datos para costear: también se marca para revisar.
      dudosa: Boolean(x.dudosa) || subtotal == null || cantidad == null || iva == null,
      // Unidades que entran a la tienda: las de la factura si son enteras.
      unidades: cantidad != null && Number.isInteger(cantidad) && cantidad > 0 ? cantidad : null,
    };
  });
  const dudosos = (Array.isArray(l.dudosos) ? l.dudosos : []).map((c) => CAMPO[c]).filter(Boolean);
  const total = numero(l.total);
  return {
    proveedor: limpio(l.proveedor_nombre, 160) ?? '',
    nit: nitTexto({ nit, dv }),
    numero: limpio(l.numero, 100) ?? '',
    fecha: fechaISO(l.fecha) ?? '',
    vencimiento: fechaISO(l.vencimiento) ?? '',
    cufe: limpio(l.cufe, 200),
    total: total ?? totalesDe(lineas).total,
    lineas,
    dudosos: [...new Set(dudosos)],
    // Cuántas líneas se leyeron y si la factura trae más de las que se aceptan.
    recortada: Array.isArray(l.lineas) && l.lineas.length > MAX_LINEAS,
  };
}

/** Días entre dos fechas AAAA-MM-DD (b - a). */
const diasEntre = (a, b) => Math.round((new Date(`${b}T12:00:00Z`) - new Date(`${a}T12:00:00Z`)) / 86_400_000);

/**
 * Valida la factura revisada antes de guardar. Devuelve { errores, factura }:
 * errores es una lista de textos para la persona (vacía si todo está bien).
 * `hoy` (AAAA-MM-DD, día de Colombia) se pasa para poder probarlo.
 */
export function validarFactura(d, hoy) {
  const errores = [];
  const proveedor = limpio(d?.proveedor, 160);
  if (!proveedor) errores.push('Escriba el nombre del proveedor.');
  const { nit, dv } = nitDe(d?.nit);
  if (!nit || nit.length < 5 || nit.length > 12) errores.push('Escriba el NIT del proveedor (solo números, con o sin dígito de verificación).');
  const numeroProveedor = limpio(d?.numero, 100);
  if (!numeroProveedor) errores.push('Escriba el número de la factura.');

  const fecha = fechaISO(d?.fecha);
  if (!fecha) errores.push('Elija la fecha de la factura.');
  else if (hoy && fecha > hoy) errores.push('La fecha de la factura no puede ser posterior a hoy.');
  else if (fecha < '2000-01-01') errores.push('Revise la fecha de la factura.');
  const vencimiento = fechaISO(d?.vencimiento) ?? fecha;
  if (fecha && vencimiento < fecha) errores.push('El vencimiento no puede ser anterior a la fecha de la factura.');

  const lineasIn = Array.isArray(d?.lineas) ? d.lineas : [];
  if (!lineasIn.length) errores.push('La factura no tiene líneas.');
  if (lineasIn.length > MAX_LINEAS) errores.push(`La factura tiene más de ${MAX_LINEAS} líneas. Regístrela en Finanzas.`);

  const lineas = lineasIn.slice(0, MAX_LINEAS).map((x, i) => {
    const n = i + 1;
    const descripcion = limpio(x?.descripcion, 255);
    if (!descripcion) errores.push(`Línea ${n}: falta la descripción.`);
    const cantidad = numero(x?.cantidad, 0, 1e7);
    if (!(cantidad > 0)) errores.push(`Línea ${n}: la cantidad debe ser mayor que cero.`);
    const subtotal = numero(x?.subtotal);
    if (subtotal == null) errores.push(`Línea ${n}: falta el subtotal antes de IVA.`);
    const ivaPorcentaje = numero(x?.ivaPorcentaje, 0, 100);
    if (ivaPorcentaje == null) errores.push(`Línea ${n}: falta el IVA (0 si no tiene).`);
    const destino = DESTINOS.includes(x?.destino) ? x.destino : null;
    if (!destino) errores.push(`Línea ${n}: elija a qué producto se suma o márquela como "no es inventario".`);
    let productId = null;
    let unidades = null;
    if (destino === 'producto') {
      productId = String(x?.productId ?? '').trim() || null;
      if (!productId) errores.push(`Línea ${n}: elija el producto.`);
      unidades = Number(x?.unidades);
      if (!Number.isInteger(unidades) || unidades < 1 || unidades > 100_000) {
        errores.push(`Línea ${n}: las unidades que entran deben ser un número entero mayor que cero.`);
        unidades = null;
      }
    }
    return {
      descripcion,
      codigo: limpio(x?.codigo, 60),
      cantidad,
      subtotal,
      ivaPorcentaje,
      iva: ivaDe(subtotal, ivaPorcentaje),
      destino,
      productId,
      unidades,
      costo: destino === 'producto' ? costoUnitario(subtotal, unidades) : null,
    };
  });

  const calculado = totalesDe(lineas);
  const totalIn = numero(d?.total);
  const total = totalIn != null && totalIn > 0 ? totalIn : calculado.total;
  if (!(total > 0)) errores.push('Revise el total a pagar.');

  return {
    errores,
    factura: {
      proveedor,
      nit,
      dv,
      numero: numeroProveedor,
      fecha,
      vencimiento,
      plazo: fecha && vencimiento ? Math.max(0, diasEntre(fecha, vencimiento)) : 0,
      cufe: limpio(d?.cufe, 200),
      fuente: ['xml', 'imagen', 'pdf', 'mano'].includes(d?.fuente) ? d.fuente : 'mano',
      lineas,
      subtotal: calculado.subtotal,
      iva: calculado.iva,
      total,
    },
  };
}
