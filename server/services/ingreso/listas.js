// Listas cerradas del ingreso de productos. Sin dependencias: las importan
// el servidor (esquemas de la IA, validación) y la PWA del celular.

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
