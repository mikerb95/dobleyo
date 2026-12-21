// Lógica pura del ingreso: de la lectura de la IA al borrador y del
// formulario al producto. Sin red ni base de datos.

import { describe, it, expect } from 'vitest';
import {
  altitudTexto, borradorDesdeLectura, camposComoTexto, descripcionFinal, frasePendiente, limpio, origenDe, slugDe, validarProducto,
} from '../normalizar.js';
import { parecidos, palabrasDe } from '../productos.js';
import { lectorFalso, lecturaDeEjemplo } from '../falso.js';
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
  it('el modelo simulado responde JSON como texto, igual que la API, y cumple el esquema', async () => {
    for (const tipo of ['cafe', 'accesorio']) {
      const msg = await lectorFalso(tipo);
      expect(msg.stop_reason).toBe('end_turn');
      expect(() => ESQUEMAS[tipo].parse(JSON.parse(msg.content[0].text))).not.toThrow();
    }
  });

  it('convierte la lectura de café y traduce los campos dudosos', () => {
    const lectura = lecturaDeEjemplo('cafe');
    const { borrador, dudosos } = borradorDesdeLectura('cafe', lectura);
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

  it('arma origen y notas, y guarda la descripción tal como se revisó', () => {
    const { producto } = validarProducto({
      ...base, municipality: 'Pitalito', department: 'Huila', notes_es: ['Panela'], notes_en: ['Panela'],
      description: 'Un café de Pitalito.', process: 'Honey', process_detail: 'honey rojo',
    });
    expect(producto.origin).toBe('Pitalito, Huila');
    expect(producto.subcategory).toBe('Huila');
    expect(JSON.parse(producto.tasting_notes)).toEqual({ es: ['Panela'], en: ['Panela'] });
    // El detalle del proceso sirve para redactar; no se pega al texto sin que la persona lo vea.
    expect(producto.description).toBe('Un café de Pitalito.');
    expect(producto.is_active).toBe(0);
  });

  it('sin foto no se publica aunque lo pidan; con foto sí', () => {
    expect(validarProducto({ ...base, is_active: true }).producto.is_active).toBe(0);
    expect(validarProducto({ ...base, is_active: true, image_url: 'https://dobleyo.cafe/a.webp' }).producto.is_active).toBe(1);
    expect(validarProducto({ ...base, image_url: 'https://dobleyo.cafe/a.webp' }).producto.is_active).toBe(0);
  });

  it('rechaza precios y puntajes imposibles', () => {
    expect(validarProducto({ ...base, price: -1 }).errores).toHaveLength(1);
    expect(validarProducto({ ...base, price: 0 }).errores).toHaveLength(1);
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

  it('frase pendiente: solo en accesorios y solo con lo que el texto no dice', () => {
    expect(frasePendiente({ category: 'cafe', description: 'Un café.', process_detail: 'honey rojo' })).toBeNull();
    const prensa = { category: 'accesorio', description: 'Prensa de vidrio de 350 ml.', capacity: '350 ml', material: 'Vidrio', model: 'Slim' };
    expect(frasePendiente(prensa)).toBe('Modelo: Slim.');
    expect(frasePendiente({ ...prensa, description: 'Prensa Slim de vidrio, 350 ml.' })).toBeNull();
    expect(frasePendiente({ category: 'accesorio', description: '', capacity: '1 L', material: 'Acero' })).toBe('Capacidad: 1 L. Material: Acero.');
  });

  it('descripción final: la revisada más la frase pendiente, nada más', () => {
    expect(descripcionFinal({ category: 'cafe', description: 'Un honey rojo.', process_detail: 'honey rojo' })).toBe('Un honey rojo.');
    expect(descripcionFinal({ category: 'cafe', description: '  ', process_detail: 'honey rojo' })).toBeNull();
    expect(descripcionFinal({ category: 'accesorio', description: '', capacity: '1 L' })).toBe('Capacidad: 1 L.');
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
