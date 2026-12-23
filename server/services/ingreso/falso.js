// Respuestas fijas del lector de fichas para pruebas y desarrollo (US$0).
// Se usan con ASISTENTE_MODELO_FALSO=1 fuera de producción, igual que el
// asistente del panel.

const USO = { input_tokens: 2400, output_tokens: 650, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };

const CAFE = {
  es_ficha_valida: true,
  departamento: 'Huila',
  municipio: 'Pitalito',
  finca: 'Finca Los Naranjos',
  productor: 'Familia Rengifo',
  variedad: 'Sidra',
  proceso: 'Honey',
  proceso_detalle: 'Honey rojo, fermentación de 48 h',
  altitud_min: 1700,
  altitud_max: 1850,
  tueste: 'Medio',
  puntaje_sca: 86.5,
  notas_es: ['Panela', 'Mandarina', 'Jazmín'],
  notas_en: ['Panela', 'Tangerine', 'Jasmine'],
  peso_gramos: 250,
  nombre: 'Pitalito Sidra Honey',
  nombre_en: 'Pitalito Sidra Honey',
  descripcion_es: 'Un Sidra del sur del Huila, cultivado entre 1.700 y 1.850 metros en la Finca Los Naranjos y trabajado con proceso honey rojo.',
  descripcion_en: 'A red honey Sidra from southern Huila, grown between 1,700 and 1,850 meters at Finca Los Naranjos.',
  meta_descripcion: 'Café Sidra honey de Pitalito, Huila, cultivado entre 1.700 y 1.850 metros. Tostado medio, en grano, 250 g.',
  dudosos: ['puntaje_sca'],
  aviso: null,
};

const ACCESORIO = {
  es_ficha_valida: true,
  tipo: 'prensa',
  marca: 'Hario',
  modelo: 'Harior Slim',
  material: 'Vidrio resistente al calor y acero inoxidable',
  capacidad: '350 ml',
  dimensiones: '13 x 9 x 18 cm',
  peso_gramos: 420,
  nombre: 'Prensa francesa Hario 350 ml',
  nombre_en: 'Hario French Press 350 ml',
  descripcion_es: 'Prensa francesa de vidrio para dos tazas. Fácil de lavar y perfecta para un café con cuerpo en la mañana.',
  descripcion_en: 'A glass French press for two cups. Easy to clean and great for a full-bodied morning brew.',
  meta_descripcion: 'Prensa francesa Hario de 350 ml en vidrio y acero: café con cuerpo para dos tazas.',
  dudosos: ['peso_gramos'],
  aviso: null,
};

// Factura de proveedor de ejemplo: dos productos que suelen existir en las
// pruebas, uno nuevo y el flete. 19 % de IVA en los productos.
const FACTURA = {
  es_factura_valida: true,
  proveedor_nombre: 'Distribuidora Cafetera del Sur S.A.S.',
  proveedor_nit: '900.123.456-7',
  numero: 'FE-1042',
  fecha: '2026-12-18',
  vencimiento: '2027-01-17',
  cufe: null,
  lineas: [
    { descripcion: 'Filtros de papel V60 x100', codigo: 'FV60-100', cantidad: 10, valor_unitario: 18000, subtotal: 180000, iva_porcentaje: 19, dudosa: false },
    { descripcion: 'Prensa francesa Hario 350 ml', codigo: 'HAR-350', cantidad: 4, valor_unitario: 52000, subtotal: 208000, iva_porcentaje: 19, dudosa: false },
    { descripcion: 'Molino manual Timemore C3', codigo: 'TM-C3', cantidad: 2, valor_unitario: 230000, subtotal: 460000, iva_porcentaje: 19, dudosa: true },
    { descripcion: 'Flete Pitalito', codigo: null, cantidad: 1, valor_unitario: 25000, subtotal: 25000, iva_porcentaje: 0, dudosa: false },
  ],
  subtotal: 873000,
  iva: 161120,
  total: 1034120,
  dudosos: [],
  aviso: null,
};

// Solo pruebas: respuestas forzadas (cortada, rechazada...) que se devuelven
// en orden antes de las normales.
const forzadas = [];

/** Solo pruebas: la próxima llamada al modelo simulado devuelve esta respuesta. */
export function forzarRespuesta(respuesta) {
  forzadas.push(respuesta);
}

/** Lectura de ejemplo por tipo, ya como objeto (para pruebas). */
export function lecturaDeEjemplo(tipo) {
  return structuredClone(tipo === 'factura' ? FACTURA : tipo === 'accesorio' ? ACCESORIO : CAFE);
}

/** Imita la respuesta de messages.create() con salida estructurada: el JSON va como texto. */
export async function lectorFalso(tipo) {
  if (forzadas.length) return { model: 'claude-sonnet-5-5', usage: USO, ...forzadas.shift() };
  return {
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    usage: USO,
    content: [{ type: 'text', text: JSON.stringify(lecturaDeEjemplo(tipo)) }],
  };
}
