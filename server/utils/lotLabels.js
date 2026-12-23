/**
 * Textos legibles para los códigos del lote (COL-REGIÓN-ALTITUD-VARIEDAD-PROCESO-SUFIJO)
 * cuando el empaque crea el producto de la tienda.
 *
 * Los vocabularios son copia de packages/shared/src/workflow.ts, que es
 * TypeScript y el servidor no lo importa: si se agrega un código allá, hay que
 * agregarlo aquí. Los valores siguen el vocabulario del catálogo
 * (server/services/ingreso/listas.js): "Lavado", "Medio", etc.
 */

export const REGION_LABELS = {
  HUI: 'Huila', NAR: 'Nariño', CAU: 'Cauca', ANT: 'Antioquia', TOL: 'Tolima',
  CAL: 'Caldas', RIS: 'Risaralda', QUI: 'Quindío', SAN: 'Santander', MAG: 'Magdalena',
};

export const VARIETY_LABELS = {
  CAT: 'Caturra', CAS: 'Castillo', VCO: 'Colombia', TIP: 'Típica', BOB: 'Bourbon',
  GER: 'Geisha', PAC: 'Pacamara',
};

export const PROCESS_LABELS = { NAT: 'Natural', HUM: 'Lavado', ANH: 'Anaeróbico' };

export const ROAST_LABELS = { LIGHT: 'Claro', MEDIUM: 'Medio', DARK: 'Oscuro' };

export const GRIND_LABELS = {
  'EXTRA-FINE': 'Extra fina', FINE: 'Fina', 'MEDIUM-FINE': 'Media fina', MEDIUM: 'Media', COARSE: 'Gruesa',
};

/** Texto del código; un código desconocido se devuelve tal cual (mejor eso que perder el dato). */
export function codeLabel(map, code) {
  if (code === null || code === undefined) return null;
  const raw = String(code).trim();
  if (!raw) return null;
  return map[raw.toUpperCase()] ?? raw;
}

/**
 * Nombre, origen, proceso y tueste del producto que crea el empaque, con el
 * mismo formato de los cafés de la tienda ("Isnos Geisha"): región y variedad.
 * El molido se distingue en el nombre porque el mismo lote puede empacarse en
 * grano y molido; el tamaño no, porque ya va en el peso del producto.
 */
export function packagedProductFields({ region, variety, process, roastLevel, presentation, grindSize } = {}) {
  const origin = codeLabel(REGION_LABELS, region) || 'Colombia';
  const varietyText = codeLabel(VARIETY_LABELS, variety);
  const base = varietyText ? `${origin} ${varietyText}` : `Café de ${origin}`;
  let name = base;
  if (presentation === 'MOLIDO') {
    const grind = codeLabel(GRIND_LABELS, grindSize);
    name = grind ? `${base}, molienda ${grind.toLowerCase()}` : `${base}, molido`;
  }
  return {
    name,
    origin,
    process: codeLabel(PROCESS_LABELS, process),
    roast: codeLabel(ROAST_LABELS, roastLevel) || 'Medio',
  };
}
