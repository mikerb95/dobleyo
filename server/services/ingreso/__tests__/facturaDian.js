// Factura electrónica de ejemplo con la estructura de la DIAN (UBL 2.1), para
// pruebas: el XML de la factura, el AttachedDocument que llega por correo y
// el .zip que manda el proveedor. Datos inventados.

import { deflateRawSync } from 'zlib';

const NS = 'xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" '
  + 'xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" '
  + 'xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2"';

export const LINEAS_DIAN = [
  { descripcion: 'Filtros de papel V60 x100', codigo: 'FV60-100', cantidad: 10, precio: 18000, iva: 19 },
  { descripcion: 'Prensa francesa Hario 350 ml', codigo: 'HAR-350', cantidad: 4, precio: 52000, iva: 19 },
  { descripcion: 'Flete Pitalito', codigo: null, cantidad: 1, precio: 25000, iva: 0 },
];

function linea(l, i) {
  const subtotal = l.cantidad * l.precio;
  const iva = Math.round(subtotal * l.iva) / 100;
  return `
  <cac:InvoiceLine>
    <cbc:ID>${i + 1}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="94">${l.cantidad}.00</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount currencyID="COP">${subtotal.toFixed(2)}</cbc:LineExtensionAmount>
    <cac:TaxTotal>
      <cbc:TaxAmount currencyID="COP">${iva.toFixed(2)}</cbc:TaxAmount>
      <cac:TaxSubtotal>
        <cbc:TaxableAmount currencyID="COP">${subtotal.toFixed(2)}</cbc:TaxableAmount>
        <cbc:TaxAmount currencyID="COP">${iva.toFixed(2)}</cbc:TaxAmount>
        <cac:TaxCategory>
          <cbc:Percent>${l.iva.toFixed(2)}</cbc:Percent>
          <cac:TaxScheme><cbc:ID>01</cbc:ID><cbc:Name>IVA</cbc:Name></cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Description>${l.descripcion}</cbc:Description>
      ${l.codigo ? `<cac:SellersItemIdentification><cbc:ID>${l.codigo}</cbc:ID></cac:SellersItemIdentification>` : ''}
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount currencyID="COP">${l.precio.toFixed(2)}</cbc:PriceAmount>
      <cbc:BaseQuantity unitCode="94">1.00</cbc:BaseQuantity>
    </cac:Price>
  </cac:InvoiceLine>`;
}

/** XML de una factura (raíz <Invoice>). */
export function facturaXml({
  numero = 'SETP990001234',
  cufe = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f9',
  fecha = '2026-12-15',
  vencimiento = '2027-01-14',
  proveedor = 'Tostadores Unidos del Huila S.A.S.',
  nit = '901234567',
  dv = '3',
  lineas = LINEAS_DIAN,
  moneda = 'COP',
} = {}) {
  const subtotal = lineas.reduce((s, l) => s + l.cantidad * l.precio, 0);
  const iva = lineas.reduce((s, l) => s + Math.round(l.cantidad * l.precio * l.iva) / 100, 0);
  return `<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<Invoice ${NS}>
  <cbc:UBLVersionID>UBL 2.1</cbc:UBLVersionID>
  <cbc:ID>${numero}</cbc:ID>
  <cbc:UUID schemeID="1" schemeName="CUFE-SHA384">${cufe}</cbc:UUID>
  <cbc:IssueDate>${fecha}</cbc:IssueDate>
  <cbc:IssueTime>10:15:00-05:00</cbc:IssueTime>
  <cbc:DueDate>${vencimiento}</cbc:DueDate>
  <cbc:InvoiceTypeCode>01</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>${moneda}</cbc:DocumentCurrencyCode>
  <cac:AccountingSupplierParty>
    <cbc:AdditionalAccountID>1</cbc:AdditionalAccountID>
    <cac:Party>
      <cac:PartyName><cbc:Name>${proveedor}</cbc:Name></cac:PartyName>
      <cac:PartyTaxScheme>
        <cbc:RegistrationName>${proveedor}</cbc:RegistrationName>
        <cbc:CompanyID schemeAgencyID="195" schemeID="${dv}" schemeName="31">${nit}</cbc:CompanyID>
        <cac:TaxScheme><cbc:ID>01</cbc:ID><cbc:Name>IVA</cbc:Name></cac:TaxScheme>
      </cac:PartyTaxScheme>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyTaxScheme>
        <cbc:RegistrationName>DobleYo Café</cbc:RegistrationName>
        <cbc:CompanyID schemeID="1" schemeName="31">900000001</cbc:CompanyID>
      </cac:PartyTaxScheme>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentMeans>
    <cbc:ID>2</cbc:ID>
    <cbc:PaymentMeansCode>31</cbc:PaymentMeansCode>
    <cbc:PaymentDueDate>${vencimiento}</cbc:PaymentDueDate>
  </cac:PaymentMeans>
  <cac:TaxTotal>
    <cbc:TaxAmount currencyID="COP">${iva.toFixed(2)}</cbc:TaxAmount>
    <cac:TaxSubtotal>
      <cbc:TaxAmount currencyID="COP">${iva.toFixed(2)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cbc:Percent>19.00</cbc:Percent>
        <cac:TaxScheme><cbc:ID>01</cbc:ID><cbc:Name>IVA</cbc:Name></cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount currencyID="COP">${subtotal.toFixed(2)}</cbc:LineExtensionAmount>
    <cbc:TaxExclusiveAmount currencyID="COP">${subtotal.toFixed(2)}</cbc:TaxExclusiveAmount>
    <cbc:TaxInclusiveAmount currencyID="COP">${(subtotal + iva).toFixed(2)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount currencyID="COP">${(subtotal + iva).toFixed(2)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>${lineas.map(linea).join('')}
</Invoice>`;
}

/** AttachedDocument (lo que llega por correo): la factura va adentro como texto. */
export function attachedDocument(opciones) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<AttachedDocument xmlns="urn:oasis:names:specification:ubl:schema:xsd:AttachedDocument-2"
  xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2"
  xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:UBLVersionID>UBL 2.1</cbc:UBLVersionID>
  <cbc:ID>${opciones?.numero ?? 'SETP990001234'}</cbc:ID>
  <cac:Attachment>
    <cac:ExternalReference>
      <cbc:MimeCode>text/xml</cbc:MimeCode>
      <cbc:EncodingCode>UTF-8</cbc:EncodingCode>
      <cbc:Description><![CDATA[${facturaXml(opciones)}]]></cbc:Description>
    </cac:ExternalReference>
  </cac:Attachment>
</AttachedDocument>`;
}

/** .zip mínimo (deflate) con los archivos dados: [{ nombre, datos }]. */
export function zipDe(archivos) {
  const locales = [];
  const centrales = [];
  let offset = 0;
  for (const { nombre, datos } of archivos) {
    const crudo = Buffer.isBuffer(datos) ? datos : Buffer.from(datos, 'utf8');
    const comprimido = deflateRawSync(crudo);
    const n = Buffer.from(nombre, 'utf8');
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(0, 14); // CRC: no se revisa al leer
    local.writeUInt32LE(comprimido.length, 18);
    local.writeUInt32LE(crudo.length, 22);
    local.writeUInt16LE(n.length, 26);
    locales.push(local, n, comprimido);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt32LE(comprimido.length, 20);
    central.writeUInt32LE(crudo.length, 24);
    central.writeUInt16LE(n.length, 28);
    central.writeUInt32LE(offset, 42);
    centrales.push(central, n);
    offset += 30 + n.length + comprimido.length;
  }
  const directorio = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(archivos.length, 8);
  fin.writeUInt16LE(archivos.length, 10);
  fin.writeUInt32LE(directorio.length, 12);
  fin.writeUInt32LE(offset, 16);
  return Buffer.concat([...locales, directorio, fin]);
}
