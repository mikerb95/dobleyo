/**
 * Lógica pura del catálogo de la tienda (ES y EN): filtros, conteos por
 * opción, orden, histograma de precios y lectura/escritura de la URL.
 *
 * La usan el servidor (al prerenderizar /tienda y /en/shop pinta los conteos
 * del catálogo completo) y el navegador (src/components/shop/Catalog.astro,
 * que aplica los filtros sin recargar). Sin acceso a BD ni al DOM.
 *
 * Reglas de conteo (las de cualquier tienda con filtros por facetas):
 * - Dentro de un grupo las opciones se suman (Cacao o Cafés); entre grupos se
 *   cruzan (Cacao y además Isnos).
 * - El número junto a una opción dice cuántos productos quedarían al marcarla,
 *   respetando los demás grupos pero no las otras opciones de su mismo grupo.
 * - Las banderas (Novedades, En oferta...) se cruzan entre sí.
 */

export const FLAGS = ['fast', 'deal', 'new', 'bestseller'] as const;
export type Flag = (typeof FLAGS)[number];

export const GROUPS = ['cat', 'origin', 'process', 'roast'] as const;
export type Group = (typeof GROUPS)[number];

export const SORTS = ['relevance', 'price-asc', 'price-desc', 'rating-desc'] as const;
export type Sort = (typeof SORTS)[number];

/** Umbrales del filtro de calificación ("4 y más"). */
export const RATING_STEPS = [4, 3, 2] as const;

/** Lo que el catálogo necesita saber de cada producto. */
export interface CatalogItem {
  id: string;
  /** Clave estable de la categoría (cafe, cacao, accesorio). */
  cat: string;
  origin: string | null;
  process: string | null;
  roast: string | null;
  price: number;
  /** Calificación efectiva (getRating): 0 si no tiene. */
  rating: number;
  flags: Record<Flag, boolean>;
  /** Posición en el orden de relevancia que decide el servidor. */
  rank: number;
}

export interface CatalogState {
  flags: Set<Flag>;
  groups: Record<Group, Set<string>>;
  min: number | null;
  max: number | null;
  rating: number | null;
  sort: Sort;
}

/** Qué filtro omitir al contar: un grupo, el precio, la calificación o una bandera. */
type Skip = Group | 'price' | 'rating' | Flag | null;

export function emptyState(): CatalogState {
  return {
    flags: new Set(),
    groups: { cat: new Set(), origin: new Set(), process: new Set(), roast: new Set() },
    min: null,
    max: null,
    rating: null,
    sort: 'relevance',
  };
}

export function cloneState(s: CatalogState): CatalogState {
  return {
    flags: new Set(s.flags),
    groups: {
      cat: new Set(s.groups.cat),
      origin: new Set(s.groups.origin),
      process: new Set(s.groups.process),
      roast: new Set(s.groups.roast),
    },
    min: s.min,
    max: s.max,
    rating: s.rating,
    sort: s.sort,
  };
}

/** ¿El producto pasa todos los filtros, salvo el que se indique en `skip`? */
export function matches(item: CatalogItem, s: CatalogState, skip: Skip = null): boolean {
  for (const f of s.flags) {
    if (f !== skip && !item.flags[f]) return false;
  }
  for (const g of GROUPS) {
    if (g === skip) continue;
    const set = s.groups[g];
    if (set.size && !set.has(String(item[g] ?? ''))) return false;
  }
  if (skip !== 'price') {
    if (s.min != null && item.price < s.min) return false;
    if (s.max != null && item.price > s.max) return false;
  }
  if (skip !== 'rating' && s.rating != null && item.rating < s.rating) return false;
  return true;
}

export function filterItems(items: CatalogItem[], s: CatalogState): CatalogItem[] {
  return items.filter((it) => matches(it, s));
}

/** Ordena una copia. Los empates conservan la relevancia del servidor. */
export function sortItems(items: CatalogItem[], sort: Sort): CatalogItem[] {
  const byRank = (a: CatalogItem, b: CatalogItem) => a.rank - b.rank;
  const out = items.slice();
  if (sort === 'price-asc') return out.sort((a, b) => a.price - b.price || byRank(a, b));
  if (sort === 'price-desc') return out.sort((a, b) => b.price - a.price || byRank(a, b));
  if (sort === 'rating-desc') return out.sort((a, b) => b.rating - a.rating || byRank(a, b));
  return out.sort(byRank);
}

/** Valores distintos de un grupo en todo el catálogo, en orden alfabético. */
export function groupValues(items: CatalogItem[], g: Group): string[] {
  const set = new Set<string>();
  for (const it of items) if (it[g]) set.add(String(it[g]));
  return [...set].sort((a, b) => a.localeCompare(b, 'es'));
}

/** Conteo por opción de un grupo (ver reglas arriba). */
export function facetCounts(items: CatalogItem[], s: CatalogState, g: Group): Map<string, number> {
  const out = new Map<string, number>();
  for (const v of groupValues(items, g)) out.set(v, 0);
  for (const it of items) {
    if (!it[g] || !matches(it, s, g)) continue;
    const v = String(it[g]);
    out.set(v, (out.get(v) ?? 0) + 1);
  }
  return out;
}

/** Cuántos productos quedarían con la bandera encendida. */
export function flagCount(items: CatalogItem[], s: CatalogState, f: Flag): number {
  let n = 0;
  for (const it of items) if (it.flags[f] && matches(it, s, f)) n++;
  return n;
}

/** Cuántos productos quedarían con cada umbral de calificación. */
export function ratingCounts(items: CatalogItem[], s: CatalogState): Map<number, number> {
  const out = new Map<number, number>();
  for (const t of RATING_STEPS) {
    let n = 0;
    for (const it of items) if (it.rating >= t && matches(it, s, 'rating')) n++;
    out.set(t, n);
  }
  return out;
}

export interface PriceBounds {
  min: number;
  max: number;
  step: number;
}

/** Límites del deslizador de precio, redondeados al paso (1.000 por defecto). */
export function priceBounds(items: CatalogItem[], step = 1000): PriceBounds {
  const prices = items.map((it) => it.price).filter((p) => Number.isFinite(p) && p > 0);
  if (!prices.length) return { min: 0, max: 0, step };
  const min = Math.floor(Math.min(...prices) / step) * step;
  const max = Math.ceil(Math.max(...prices) / step) * step;
  return { min, max, step };
}

/**
 * Histograma de precios: cuántos productos caen en cada tramo, contando los
 * que pasan los demás filtros (no el de precio, que es lo que se está eligiendo).
 */
export function priceBins(items: CatalogItem[], s: CatalogState, bounds: PriceBounds, bins: number): number[] {
  const out = new Array(Math.max(1, bins)).fill(0);
  const span = bounds.max - bounds.min;
  for (const it of items) {
    if (!matches(it, s, 'price')) continue;
    const i = span > 0 ? Math.min(out.length - 1, Math.floor(((it.price - bounds.min) / span) * out.length)) : 0;
    out[Math.max(0, i)]++;
  }
  return out;
}

/**
 * Alto de una barra del histograma (0 a 1). Con pocos productos un tramo con
 * uno solo no llena la altura: la escala parte de 4 para que el histograma
 * se lea como reparto y no como código de barras.
 */
export function binHeight(n: number, max: number): number {
  return n > 0 ? 0.22 + 0.78 * (n / Math.max(4, max)) : 0;
}

/**
 * Qué grupos vale la pena mostrar: los que separan productos. Un grupo con una
 * sola opción (todo el catálogo es "Lavado") no filtra nada y se oculta. Se
 * decide sobre el catálogo completo para que la barra no salte al filtrar.
 */
export function visibleGroups(items: CatalogItem[]): {
  groups: Group[];
  price: boolean;
  rating: boolean;
} {
  const groups = GROUPS.filter((g) => groupValues(items, g).length >= 2);
  const b = priceBounds(items);
  const total = items.length;
  const rating = RATING_STEPS.some((t) => {
    const n = items.filter((it) => it.rating >= t).length;
    return n > 0 && n < total;
  });
  return { groups, price: b.max > b.min, rating };
}

/** ¿Algún producto tiene calificación? Si no, ordenar por calificación no sirve. */
export function hasRatings(items: CatalogItem[]): boolean {
  return items.some((it) => it.rating > 0);
}

export function activeCount(s: CatalogState): number {
  let n = s.flags.size;
  for (const g of GROUPS) n += s.groups[g].size;
  if (s.min != null || s.max != null) n++;
  if (s.rating != null) n++;
  return n;
}

// ─── URL ───────────────────────────────────────────────────────────────────
// Claves iguales en los dos idiomas. Los valores van tal cual (URLSearchParams
// los codifica) y repetidos por opción: un origen como "Isnos, Huila" lleva coma.

const PARAM: Record<Group, string> = { cat: 'cat', origin: 'origin', process: 'process', roast: 'roast' };

function toInt(v: string | null): number | null {
  if (v == null || v.trim() === '') return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/**
 * Lee el estado desde la URL. Descarta lo que no exista en el catálogo (un
 * enlace viejo con un origen que ya no se vende no deja la rejilla vacía).
 */
export function parseState(params: URLSearchParams, items: CatalogItem[]): CatalogState {
  const s = emptyState();
  for (const f of (params.get('f') ?? '').split(',')) {
    if ((FLAGS as readonly string[]).includes(f)) s.flags.add(f as Flag);
  }
  for (const g of GROUPS) {
    const known = new Set(groupValues(items, g));
    for (const v of params.getAll(PARAM[g])) if (known.has(v)) s.groups[g].add(v);
  }
  s.min = toInt(params.get('min'));
  s.max = toInt(params.get('max'));
  if (s.min != null && s.max != null && s.min > s.max) [s.min, s.max] = [s.max, s.min];
  const r = toInt(params.get('rating'));
  s.rating = r != null && (RATING_STEPS as readonly number[]).includes(r) ? r : null;
  const sort = params.get('sort');
  if (sort && (SORTS as readonly string[]).includes(sort)) s.sort = sort as Sort;
  return s;
}

/** Escribe el estado en parámetros; lo que está por defecto no se escribe. */
export function stateToParams(s: CatalogState): URLSearchParams {
  const p = new URLSearchParams();
  if (s.flags.size) p.set('f', FLAGS.filter((f) => s.flags.has(f)).join(','));
  for (const g of GROUPS) for (const v of [...s.groups[g]].sort()) p.append(PARAM[g], v);
  if (s.min != null) p.set('min', String(s.min));
  if (s.max != null) p.set('max', String(s.max));
  if (s.rating != null) p.set('rating', String(s.rating));
  if (s.sort !== 'relevance') p.set('sort', s.sort);
  return p;
}

/** Parámetros que maneja el catálogo: los demás de la URL se conservan. */
export const CATALOG_PARAMS = ['f', ...Object.values(PARAM), 'min', 'max', 'rating', 'sort'];
