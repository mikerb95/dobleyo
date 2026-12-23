// Lectura de la factura electrónica de la DIAN (UBL 2.1) sin IA: exacta y
// sin costo. Devuelve lo mismo que devuelve la IA al leer una foto o un PDF
// de factura (esquema FacturaProveedor), así el resto del recorrido es igual.
//
// Acepta:
// - El XML de la factura (raíz <Invoice>).
// - El XML que llega por correo (raíz <AttachedDocument>), que trae la
//   factura adentro, como texto, en cac:Attachment/cac:ExternalReference/cbc:Description.
// - El .zip que mandan los proveedores, con ese XML (y casi siempre el PDF).
//
// Módulo puro: sin red ni base de datos.

import { inflateRawSync } from 'zlib';
import { XMLParser, XMLValidator } from 'fast-xml-parser';

const MAX_DESCOMPRIMIDO = 6 * 1024 * 1024;
const MAX_ENTRADAS_ZIP = 60;

export class ErrorFacturaXml extends Error {}

// ── ZIP ──────────────────────────────────────────────────────────────────

/**
 * Archivos de un .zip: [{ nombre, datos }]. Solo lo necesario para los .zip
 * de factura electrónica (sin ZIP64 ni cifrado). Con tope de tamaño por
 * archivo para no inflar un .zip malicioso.
 */
export function leerZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22) throw new ErrorFacturaXml('El .zip está vacío o dañado.');
  // Fin del directorio central: firma 0x06054b50 en los últimos 64 KB.
  let fin = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 0xffff); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin < 0) throw new ErrorFacturaXml('El .zip está dañado.');
  const total = buffer.readUInt16LE(fin + 10);
  if (total > MAX_ENTRADAS_ZIP) throw new ErrorFacturaXml('El .zip trae demasiados archivos.');
  let p = buffer.readUInt32LE(fin + 16);

  const archivos = [];
  for (let n = 0; n < total; n += 1) {
    if (p + 46 > buffer.length || buffer.readUInt32LE(p) !== 0x02014b50) throw new ErrorFacturaXml('El .zip está dañado.');
    const flags = buffer.readUInt16LE(p + 8);
    const metodo = buffer.readUInt16LE(p + 10);
    const comprimido = buffer.readUInt32LE(p + 20);
    const tamano = buffer.readUInt32LE(p + 24);
    const largoNombre = buffer.readUInt16LE(p + 28);
    const largoExtra = buffer.readUInt16LE(p + 30);
    const largoComentario = buffer.readUInt16LE(p + 32);
    const local = buffer.readUInt32LE(p + 42);
    const nombre = buffer.toString('utf8', p + 46, p + 46 + largoNombre);
    p += 46 + largoNombre + largoExtra + largoComentario;

    if (nombre.endsWith('/')) continue;
    if (flags & 0x1) throw new ErrorFacturaXml('El .zip tiene clave. Súbalo sin clave o suba el XML.');
    if (tamano > MAX_DESCOMPRIMIDO) continue; // no es el XML de una factura
    if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== 0x04034b50) throw new ErrorFacturaXml('El .zip está dañado.');
    const inicio = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
    const crudo = buffer.subarray(inicio, inicio + comprimido);
    let datos;
    if (metodo === 0) datos = crudo;
    else if (metodo === 8) {
      try {
        datos = inflateRawSync(crudo, { maxOutputLength: MAX_DESCOMPRIMIDO });
      } catch {
        throw new ErrorFacturaXml('El .zip está dañado.');
      }
    } else continue;
    archivos.push({ nombre, datos });
  }
  return archivos;
}

/** El XML de la factura dentro de un .zip (texto), o error si no lo trae. */
export function xmlDelZip(buffer) {
  const xmls = leerZip(buffer).filter((a) => /\.xml$/i.test(a.nombre));
  if (!xmls.length) throw new ErrorFacturaXml('El .zip no trae el XML de la factura.');
  const textos = xmls.map((a) => a.datos.toString('utf8'));
  return textos.find((t) => /<(\w+:)?(Invoice|AttachedDocument)[\s>]/.test(t)) ?? textos[0];
}

// ── XML ──────────────────────────────────────────────────────────────────

const LISTAS = new Set(['InvoiceLine', 'TaxTotal', 'TaxSubtotal', 'Attachment', 'AllowanceCharge', 'WithholdingTaxTotal']);

const lector = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  isArray: (nombre) => LISTAS.has(nombre),
});

function analizar(texto) {
  // Sin DOCTYPE ni entidades propias: una factura no los trae y así no hay
  // forma de inflar el documento con entidades anidadas.
  if (/<!DOCTYPE|<!ENTITY/i.test(texto)) throw new ErrorFacturaXml('El XML trae declaraciones que no son de una factura.');
  // El lector tolera etiquetas sin cerrar: un XML cortado daría una factura a medias.
  if (XMLValidator.validate(texto) !== true) throw new ErrorFacturaXml('El XML está dañado o incompleto.');
  try {
    return lector.parse(texto);
  } catch {
    throw new ErrorFacturaXml('El XML está dañado o incompleto.');
  }
}

const uno = (x) => (Array.isArray(x) ? x[0] : x);
const lista = (x) => (x == null ? [] : Array.isArray(x) ? x : [x]);

/** Texto de un nodo, tenga o no atributos. */
function txt(nodo) {
  const n = uno(nodo);
  if (n == null) return null;
  if (typeof n === 'string' || typeof n === 'number') return String(n).trim() || null;
  const t = n['#text'];
  return t == null ? null : String(t).trim() || null;
}

function num(nodo) {
  const t = txt(nodo);
  if (t == null) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}

const redondo = (n) => (n == null ? null : Math.round(n * 100) / 100);
const pesos = (n) => `$${Math.round(n).toLocaleString('es-CO')}`;

/** IVA (esquema 01 de la DIAN) de un bloque TaxTotal: { porcentaje, monto, otros }. */
function impuestos(taxTotals) {
  let porcentaje = null;
  let monto = 0;
  let otros = false;
  for (const tt of lista(taxTotals)) {
    for (const st of lista(tt?.TaxSubtotal)) {
      const esquema = txt(st?.TaxCategory?.TaxScheme?.ID);
      if (esquema === '01') {
        porcentaje = num(st?.TaxCategory?.Percent) ?? num(st?.Percent) ?? porcentaje;
        monto += num(st?.TaxAmount) ?? 0;
      } else if (esquema && (num(st?.TaxAmount) ?? 0) > 0) {
        otros = true;
      }
    }
  }
  return { porcentaje, monto, otros };
}

function nitDelTercero(party) {
  const fuentes = [uno(party?.PartyTaxScheme), uno(party?.PartyLegalEntity), uno(party?.PartyIdentification)];
  for (const f of fuentes) {
    const nodo = uno(f?.CompanyID ?? f?.ID);
    const numero = txt(nodo);
    if (!numero) continue;
    const dv = typeof nodo === 'object' ? String(nodo['@_schemeID'] ?? '').trim() : '';
    return /^\d$/.test(dv) ? `${numero}-${dv}` : numero;
  }
  return null;
}

function nombreDelTercero(party) {
  return (
    txt(uno(party?.PartyTaxScheme)?.RegistrationName) ??
    txt(uno(party?.PartyLegalEntity)?.RegistrationName) ??
    txt(uno(party?.PartyName)?.Name)
  );
}

/** La factura que viene adentro de un AttachedDocument (texto de cbc:Description). */
function facturaAdjunta(adjunto) {
  for (const a of lista(adjunto?.Attachment)) {
    const descripcion = txt(a?.ExternalReference?.Description);
    if (descripcion && /<(\w+:)?Invoice[\s>]/.test(descripcion)) return descripcion;
  }
  return null;
}

function noValida(aviso) {
  return {
    es_factura_valida: false,
    proveedor_nombre: null, proveedor_nit: null, numero: null, fecha: null, vencimiento: null, cufe: null,
    lineas: [], subtotal: null, iva: null, total: null, dudosos: [], aviso,
  };
}

/**
 * Del texto XML a la lectura (mismo formato que la IA).
 * Lanza ErrorFacturaXml si el XML no se puede leer.
 */
export function facturaDesdeXml(texto) {
  let doc = analizar(String(texto ?? ''));
  if (doc.AttachedDocument) {
    const interna = facturaAdjunta(doc.AttachedDocument);
    if (!interna) {
      return noValida('El XML es un documento de la DIAN, pero no trae una factura adentro. Suba el XML de la factura o el .zip completo.');
    }
    doc = analizar(interna);
  }
  if (doc.CreditNote) return noValida('Es una nota crédito, no una factura de compra.');
  if (doc.DebitNote) return noValida('Es una nota débito, no una factura de compra.');
  if (doc.ApplicationResponse) return noValida('Es la respuesta de la DIAN, no la factura. Suba el XML de la factura o el .zip completo.');
  const inv = doc.Invoice;
  if (!inv) return noValida('El XML no es una factura electrónica.');

  const avisos = [];
  const moneda = txt(inv.DocumentCurrencyCode);
  if (moneda && moneda !== 'COP') avisos.push(`La factura está en ${moneda}, no en pesos: revise los valores.`);

  const party = inv.AccountingSupplierParty?.Party;
  const lineas = lista(inv.InvoiceLine).map((l) => {
    const cantidad = num(l.InvoicedQuantity);
    const subtotal = num(l.LineExtensionAmount);
    const precio = num(l.Price?.PriceAmount);
    const base = num(l.Price?.BaseQuantity) || 1;
    const imp = impuestos(l.TaxTotal);
    const item = uno(l.Item);
    const descripcion = txt(item?.Description) ?? txt(item?.Name) ?? 'Línea sin descripción';
    if (imp.otros) avisos.push(`"${descripcion.slice(0, 60)}" tiene otro impuesto además del IVA: revise su costo.`);
    return {
      descripcion,
      codigo: txt(item?.SellersItemIdentification?.ID) ?? txt(item?.StandardItemIdentification?.ID),
      cantidad,
      valor_unitario: redondo(precio != null ? precio / base : subtotal != null && cantidad ? subtotal / cantidad : null),
      subtotal: redondo(subtotal),
      iva_porcentaje: imp.porcentaje ?? (imp.monto === 0 ? 0 : null),
      dudosa: false,
    };
  });

  const total = inv.LegalMonetaryTotal ?? {};
  const descuentos = num(total.AllowanceTotalAmount) ?? 0;
  const cargos = num(total.ChargeTotalAmount) ?? 0;
  if (descuentos > 0) avisos.push(`La factura tiene descuentos generales por ${pesos(descuentos)} que no se reparten en el costo de cada producto.`);
  if (cargos > 0) avisos.push(`La factura tiene cargos generales por ${pesos(cargos)} que no se reparten en el costo de cada producto.`);

  const iva = impuestos(inv.TaxTotal);
  return {
    es_factura_valida: true,
    proveedor_nombre: nombreDelTercero(party),
    proveedor_nit: nitDelTercero(party),
    numero: txt(inv.ID),
    fecha: txt(inv.IssueDate),
    vencimiento: txt(inv.DueDate) ?? txt(uno(inv.PaymentMeans)?.PaymentDueDate),
    cufe: txt(inv.UUID),
    lineas,
    subtotal: redondo(num(total.LineExtensionAmount)),
    iva: redondo(iva.monto),
    total: redondo(num(total.PayableAmount) ?? num(total.TaxInclusiveAmount)),
    dudosos: [],
    aviso: avisos.length ? avisos.join(' ') : null,
  };
}
