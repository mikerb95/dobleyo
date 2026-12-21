// Lógica pura del ingreso: de la lectura de la IA al borrador y del
// formulario al producto. Sin red ni base de datos.

import { describe, it, expect } from 'vitest';
import {
  altitudTexto, borradorDesdeLectura, camposComoTexto, descripcionFinal, limpio, origenDe, slugDe, validarProducto,
} from '../normalizar.js';
import { parecidos, palabrasDe } from '../productos.js';
import { lectorFalso } from '../falso.js';
import { ESQUEMAS } from '../esquemas.js';
import { medidasReducidas } from '../../../../src/components/ingreso/imagen.js';
import { aEnvio, aFormulario, margen } from '../../../../src/components/ingreso/campos.js';

const RAYA = String.fromCharCode(0x2014);

describe('limpio', () => {
  it('quita rayas largas y espacios de sobra', () => {
    expect(limpio(`Dulce ${RAYA} floral`)).toBe('Dulce, floral');
    expect(limpio(`1700${RAYA}1900 m`)).toBe('1700-1900 m');
    expect(limpio('   ')).toBeNull();
  });
});

describe('borradorDesdeLectura', () => {
  it('convierte la lectura de café y traduce los campos dudosos', async () => {
    const { parsed_output } = await lectorFalso('cafe');
    expect(() => ESQUEMAS.cafe.parse(parsed_output)).not.toThrow();
    const { borrador, dudosos } = borradorDesdeLectura('cafe', parsed_output);
    expect(borrador).toMatchObject({ category: 'cafe', department: 'Huila', municipality: 'Pitalito', variety: 'Sidra', altitude_min: 1700, altitude_max: 1850 });
    expect(dudosos).toEqual(['sca_score']);
  });

  it('descarta valores fuera de rango o de lista en vez de pasarlos', () => {
    const { borrador } = borradorDesdeLectura('cafe', {
      departamento: 'Atlántida', proceso: 'Lavado', tueste: 'Medio claro', puntaje_sca: 112,
      altitud_min: 1900, altitud_max: 1600, peso_gramos: -5, notas_es: ['A', 'B', 'C', 'D', 'E', 'F'],
    });
    expect(borrador.department).toBeNull();
    expect(borrador.roast).toBeNull();
    expect(borrador.sca_score).toBeNull();
    expect(borrador.weight).toBeNull();
    expect([borrador.altitude_min, borrador.altitude_max]).toEqual([1600, 1900]);
    expect(borrador.notes_es).toHaveLength(5);
  });

  it('con proceso "Otro" muestra el detalle de la ficha', () => {
    const { borrador } = borradorDesdeLectura('cafe', { proceso: 'Otro', proceso_detalle: 'Maceración carbónica' });
    expect(borrador.process).toBe('Maceración carbónica');
    expect(borrador.process_detail).toBeNull();
  });

  it('un tipo de accesorio desconocido queda en "otro"', () => {
    const { borrador } = borradorDesdeLectura('accesorio', { tipo: 'licuadora', marca: 'X' });
    expect(borrador.subcategory).toBe('otro');
  });
});

describe('validarProducto', () => {
  const base = { category: 'cafe', name: 'Pitalito Sidra', price: 52000, stock_quantity: 12 };

  it('pide nombre, precio y categoría', () => {
    expect(validarProducto({}).errores.length).toBeGreaterThanOrEqual(3);
    expect(validarProducto(base).errores).toEqual([]);
  });

  it('arma origen, notas y descripción con el detalle del proceso', () => {
    const { producto } = validarProducto({
      ...base, municipality: 'Pitalito', department: 'Huila', notes_es: ['Panela'], notes_en: ['Panela'],
      description: 'Un café dulce.', process: 'Honey', process_detail: 'honey rojo',
    });
    expect(producto.origin).toBe('Pitalito, Huila');
    expect(producto.subcategory).toBe('Huila');
    expect(JSON.parse(producto.tasting_notes)).toEqual({ es: ['Panela'], en: ['Panela'] });
    expect(producto.description).toBe('Un café dulce. Proceso: honey rojo.');
    expect(producto.is_active).toBe(0);
  });

  it('rechaza precios y puntajes imposibles', () => {
    expect(validarProducto({ ...base, price: -1 }).errores).toHaveLength(1);
    expect(validarProducto({ ...base, sca_score: 150 }).errores).toHaveLength(1);
    expect(validarProducto({ ...base, altitude_min: 9000 }).errores).toHaveLength(1);
  });

  it('a un accesorio no le guarda campos de café, y suma los datos técnicos al texto', () => {
    const { producto } = validarProducto({
      category: 'accesorio', name: 'Prensa', price: 90000, subcategory: 'prensa', variety: 'Geisha',
      description: 'Para dos tazas.', capacity: '350 ml', model: 'Slim',
    });
    expect(producto.variety).toBeNull();
    expect(producto.subcategory).toBe('prensa');
    expect(producto.description).toBe('Para dos tazas. Modelo: Slim. Capacidad: 350 ml.');
  });

  it('solo acepta enlaces https como imagen', () => {
    expect(validarProducto({ ...base, image_url: 'javascript:alert(1)' }).producto.image_url).toBeNull();
  });
});

describe('ayudas', () => {
  it('origen, altitud y slug', () => {
    expect(origenDe('', 'Huila')).toBe('Huila');
    expect(altitudTexto(1700, 1850)).toBe('1.700 a 1.850 msnm');
    expect(altitudTexto(1800, 1800)).toBe('1.800 msnm');
    expect(slugDe('Café Ñame Geisha 250 g')).toBe('cafe-name-geisha-250-g');
  });

  it('campos como texto deja fuera lo vacío', () => {
    const t = camposComoTexto('cafe', { variety: 'Geisha', department: '', notes_es: ['Jazmín', 'Durazno'] });
    expect(t).toBe('Variedad: Geisha\nNotas: Jazmín, Durazno');
  });

  it('descripción sin detalle repetido', () => {
    expect(descripcionFinal({ category: 'cafe', description: 'Proceso honey rojo.', process_detail: 'honey rojo' })).toBe('Proceso honey rojo.');
  });
});

describe('parecidos', () => {
  const filas = [
    { id: 'cf-pitalito', name: 'Pitalito Sidra', origin: 'Pitalito, Huila', variety: 'Sidra' },
    { id: 'cf-isnos', name: 'Isnos Geisha', origin: 'Isnos, Huila', variety: 'Geisha' },
    { id: 'cf-nar', name: 'Nariño', origin: 'Nariño' },
  ];

  it('encuentra el que comparte palabras con significado', () => {
    const r = parecidos(filas, { name: 'Sidra Honey', municipality: 'Pitalito', department: 'Huila' });
    expect(r[0].id).toBe('cf-pitalito');
    expect(r.map((x) => x.id)).not.toContain('cf-nar');
  });

  it('ignora palabras vacías y pesos', () => {
    expect(palabrasDe('Café de Huila 250g en grano')).toEqual(['huila']);
    expect(parecidos(filas, { name: 'Café 250 g' })).toEqual([]);
  });
});

describe('ayudas del celular', () => {
  it('reduce la foto conservando la proporción', () => {
    expect(medidasReducidas(4000, 3000)).toEqual({ ancho: 1568, alto: 1176 });
    expect(medidasReducidas(800, 600)).toEqual({ ancho: 800, alto: 600 });
  });

  it('formulario: notas como texto, envío como lista y números', () => {
    const f = aFormulario({ notes_es: ['Panela', 'Jazmín'], farm: null });
    expect(f).toEqual({ notes_es: 'Panela, Jazmín', farm: '' });
    expect(aEnvio({ ...f, price: '52.000', sca_score: '86,5' })).toMatchObject({ notes_es: ['Panela', 'Jazmín'], price: 52000, sca_score: 86.5 });
    expect(margen(50000, 30000)).toBe(40);
    expect(margen(50000, '')).toBeNull();
  });
});
