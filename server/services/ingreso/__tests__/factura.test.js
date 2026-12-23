// Facturas de proveedor: lectura del XML de la DIAN (sin IA), del .zip, y la
// normalización y validación de lo que se guarda. Módulos puros.

import { describe, it, expect } from 'vitest';
import { facturaDesdeXml, leerZip, xmlDelZip, ErrorFacturaXml } from '../facturaXml.js';
import {
  borradorFactura, costoUnitario, fechaISO, nitDe, nitTexto, totalesDe, validarFactura, MAX_LINEAS,
} from '../normalizarFactura.js';
import { FacturaProveedor } from '../esquemas.js';
import { lecturaDeEjemplo } from '../falso.js';
import { attachedDocument, facturaXml, zipDe } from './facturaDian.js';

describe('facturaDesdeXml', () => {
  it('lee proveedor, NIT con dígito de verificación, fechas, CUFE, líneas e IVA', () => {
    const l = facturaDesdeXml(facturaXml());
    expect(l.es_factura_valida).toBe(true);
    expect(l.proveedor_nombre).toBe('Tostadores Unidos del Huila S.A.S.');
    expect(l.proveedor_nit).toBe('901234567-3');
    expect(l.numero).toBe('SETP990001234');
    expect(l.fecha).toBe('2026-12-15');
    expect(l.vencimiento).toBe('2027-01-14');
    expect(l.cufe).toMatch(/^a1b2/);
    expect(l.lineas).toHaveLength(3);
    expect(l.lineas[0]).toEqual({
      descripcion: 'Filtros de papel V60 x100', codigo: 'FV60-100', cantidad: 10,
      valor_unitario: 18000, subtotal: 180000, iva_porcentaje: 19, dudosa: false,
    });
    expect(l.lineas[2]).toMatchObject({ descripcion: 'Flete Pitalito', codigo: null, iva_porcentaje: 0 });
    expect(l.subtotal).toBe(413000);
    expect(l.iva).toBe(73720);
    expect(l.total).toBe(486720);
    expect(l.aviso).toBeNull();
  });

  it('cumple el mismo esquema que la lectura con IA', () => {
    expect(FacturaProveedor.safeParse(facturaDesdeXml(facturaXml())).success).toBe(true);
  });

  it('saca la factura de adentro del AttachedDocument que llega por correo', () => {
    const l = facturaDesdeXml(attachedDocument({ numero: 'FE-77' }));
    expect(l.es_factura_valida).toBe(true);
    expect(l.numero).toBe('FE-77');
    expect(l.lineas).toHaveLength(3);
  });

  it('una nota crédito o un XML ajeno no son facturas', () => {
    const nota = facturaXml().replace(/<Invoice /, '<CreditNote ').replace('</Invoice>', '</CreditNote>');
    expect(facturaDesdeXml(nota)).toMatchObject({ es_factura_valida: false, aviso: expect.stringMatching(/nota crédito/) });
    expect(facturaDesdeXml('<?xml version="1.0"?><Pedido><ID>1</ID></Pedido>').es_factura_valida).toBe(false);
  });

  it('avisa si la factura no está en pesos', () => {
    expect(facturaDesdeXml(facturaXml({ moneda: 'USD' })).aviso).toMatch(/USD/);
  });

  it('rechaza XML con DOCTYPE o entidades (no son de una factura y podrían inflarse)', () => {
    const malo = '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "aaaa">]><Invoice>&a;</Invoice>';
    expect(() => facturaDesdeXml(malo)).toThrow(ErrorFacturaXml);
    expect(() => facturaDesdeXml('<Invoice><cbc:ID>')).toThrow(ErrorFacturaXml);
  });
});

describe('zip de la factura electrónica', () => {
  it('encuentra el XML entre los archivos del .zip', () => {
    const zip = zipDe([
      { nombre: 'ad0901234567.pdf', datos: Buffer.from('%PDF-1.4 falso') },
      { nombre: 'ad0901234567.xml', datos: attachedDocument() },
    ]);
    expect(leerZip(zip).map((a) => a.nombre)).toEqual(['ad0901234567.pdf', 'ad0901234567.xml']);
    expect(facturaDesdeXml(xmlDelZip(zip)).lineas).toHaveLength(3);
  });

  it('avisa si el .zip no trae XML o está dañado', () => {
    expect(() => xmlDelZip(zipDe([{ nombre: 'factura.pdf', datos: 'x' }]))).toThrow(/no trae el XML/);
    expect(() => xmlDelZip(Buffer.from('esto no es un zip, solo texto suelto'))).toThrow(ErrorFacturaXml);
  });
});

describe('normalización', () => {
  it('NIT con o sin puntos, guion y dígito de verificación', () => {
    expect(nitDe('900.123.456-7')).toEqual({ nit: '900123456', dv: '7' });
    expect(nitDe('9001234567')).toEqual({ nit: '900123456', dv: '7' });
    expect(nitDe('1.020.304.050')).toEqual({ nit: '1020304050', dv: null });
    expect(nitDe('')).toEqual({ nit: null, dv: null });
    expect(nitTexto({ nit: '900123456', dv: '7' })).toBe('900123456-7');
  });

  it('fechas AAAA-MM-DD o DD/MM/AAAA; las imposibles quedan en null', () => {
    expect(fechaISO('2026-12-05')).toBe('2026-12-05');
    expect(fechaISO('5/12/2026')).toBe('2026-12-05');
    expect(fechaISO('2026-02-30')).toBeNull();
    expect(fechaISO('mañana')).toBeNull();
  });

  it('costo por unidad sin IVA y totales de las líneas', () => {
    expect(costoUnitario(180000, 10)).toBe(18000);
    expect(costoUnitario(100000, 3)).toBe(33333);
    expect(costoUnitario(100000, 0)).toBeNull();
    expect(totalesDe([
      { subtotal: 180000, ivaPorcentaje: 19 },
      { subtotal: 25000, ivaPorcentaje: 0 },
    ])).toEqual({ subtotal: 205000, iva: 34200, total: 239200 });
  });

  it('borrador: completa subtotales que faltan y marca para revisar lo incompleto', () => {
    const b = borradorFactura({
      ...lecturaDeEjemplo('factura'),
      lineas: [
        { descripcion: 'Filtros', codigo: null, cantidad: 3, valor_unitario: 1000, subtotal: null, iva_porcentaje: 19, dudosa: false },
        { descripcion: 'Café verde', codigo: null, cantidad: 2.5, valor_unitario: null, subtotal: 50000, iva_porcentaje: null, dudosa: false },
      ],
      dudosos: ['numero', 'campo_raro'],
    });
    expect(b.nit).toBe('900123456-7');
    expect(b.lineas[0]).toMatchObject({ id: 'l1', subtotal: 3000, unidades: 3, dudosa: false });
    // Cantidad con decimales: las unidades de tienda las decide la persona; sin IVA leído, se revisa.
    expect(b.lineas[1]).toMatchObject({ valorUnitario: 20000, unidades: null, dudosa: true });
    expect(b.dudosos).toEqual(['numero']);
  });

  it('borrador: recorta las facturas con más líneas de las que se aceptan', () => {
    const muchas = Array.from({ length: MAX_LINEAS + 5 }, (_, i) => ({
      descripcion: `P${i}`, codigo: null, cantidad: 1, valor_unitario: 1, subtotal: 1, iva_porcentaje: 0, dudosa: false,
    }));
    const b = borradorFactura({ ...lecturaDeEjemplo('factura'), lineas: muchas });
    expect(b.lineas).toHaveLength(MAX_LINEAS);
    expect(b.recortada).toBe(true);
  });
});

describe('validarFactura', () => {
  const base = () => ({
    proveedor: 'Distribuidora Cafetera del Sur S.A.S.',
    nit: '900.123.456-7',
    numero: 'FE-1042',
    fecha: '2026-12-18',
    vencimiento: '2027-01-17',
    total: 486720,
    fuente: 'xml',
    lineas: [
      { descripcion: 'Filtros V60', cantidad: 10, subtotal: 180000, ivaPorcentaje: 19, destino: 'producto', productId: 'acc-filtros', unidades: 20 },
      { descripcion: 'Flete', cantidad: 1, subtotal: 25000, ivaPorcentaje: 0, destino: 'otro' },
    ],
  });

  it('calcula el costo sin IVA por unidad de tienda, el IVA y el plazo', () => {
    const { errores, factura } = validarFactura(base(), '2026-12-23');
    expect(errores).toEqual([]);
    expect(factura).toMatchObject({ nit: '900123456', dv: '7', plazo: 30, subtotal: 205000, iva: 34200, total: 486720, fuente: 'xml' });
    // 10 cajas facturadas que entran como 20 unidades a la tienda: el costo es por unidad.
    expect(factura.lineas[0]).toMatchObject({ costo: 9000, iva: 34200, unidades: 20 });
    expect(factura.lineas[1]).toMatchObject({ destino: 'otro', productId: null, costo: null });
  });

  it('pide lo que falta, con el número de línea', () => {
    const d = base();
    d.proveedor = '';
    d.nit = '12';
    d.lineas[0].unidades = 0;
    d.lineas[1].destino = null;
    const { errores } = validarFactura(d, '2026-12-23');
    expect(errores).toEqual([
      'Escriba el nombre del proveedor.',
      'Escriba el NIT del proveedor (solo números, con o sin dígito de verificación).',
      'Línea 1: las unidades que entran deben ser un número entero mayor que cero.',
      'Línea 2: elija a qué producto se suma o márquela como "no es inventario".',
    ]);
  });

  it('no acepta fechas futuras ni vencimientos anteriores a la factura', () => {
    expect(validarFactura({ ...base(), fecha: '2026-12-30' }, '2026-12-23').errores).toContain('La fecha de la factura no puede ser posterior a hoy.');
    expect(validarFactura({ ...base(), vencimiento: '2026-12-01' }, '2026-12-23').errores)
      .toContain('El vencimiento no puede ser anterior a la fecha de la factura.');
  });

  it('sin vencimiento, vence el mismo día (plazo 0)', () => {
    const { factura } = validarFactura({ ...base(), vencimiento: '' }, '2026-12-23');
    expect(factura).toMatchObject({ vencimiento: '2026-12-18', plazo: 0 });
  });
});
