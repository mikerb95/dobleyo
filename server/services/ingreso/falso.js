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
  descripcion_es: 'Un Sidra del sur del Huila con proceso honey rojo. En la taza vas a encontrar panela y mandarina, con un final floral a jazmín.',
  descripcion_en: 'A red honey Sidra from southern Huila. Expect panela and tangerine in the cup, with a floral jasmine finish.',
  meta_descripcion: 'Café Sidra honey de Pitalito, Huila: notas de panela, mandarina y jazmín. Tostado medio, en grano, 250 g.',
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

/** Imita la respuesta de messages.parse() con el resultado ya validado. */
export async function lectorFalso(tipo) {
  return {
    model: 'claude-sonnet-5-5',
    stop_reason: 'end_turn',
    usage: USO,
    parsed_output: structuredClone(tipo === 'accesorio' ? ACCESORIO : CAFE),
  };
}
