/**
 * Nivel de motion de la navegación según la capacidad del equipo. Sin DOM: el
 * navegador reúne las señales y estas funciones deciden (con pruebas).
 *
 * - alto:   mega menú con coreografía (GSAP) y granos en un canvas con física.
 * - medio:  mega menú con transiciones CSS y los granos de siempre.
 * - basico: la navbar actual, sin mega menú. No descarga nada más.
 *
 * Primero se decide con señales instantáneas del navegador (núcleos, memoria,
 * red, ahorro de datos, movimiento reducido). Varias solo existen en Chromium,
 * así que el árbitro final es medir los fotogramas reales: si el equipo no
 * sostiene la fluidez, baja de nivel, nunca sube.
 */

export type Tier = 'alto' | 'medio' | 'basico';

export const TIERS: readonly Tier[] = ['basico', 'medio', 'alto'];

export interface TierSignals {
  /** prefers-reduced-motion: reduce */
  reducedMotion: boolean;
  /** (hover: hover) and (pointer: fine): mouse o trackpad. */
  finePointer: boolean;
  /** Ancho de la ventana en px (el mega menú es de escritorio). */
  viewportWidth: number;
  /** navigator.hardwareConcurrency */
  cores?: number;
  /** navigator.deviceMemory, en GB (solo Chromium, tope 8). */
  memoryGb?: number;
  /** navigator.connection.saveData (solo Chromium). */
  saveData?: boolean;
  /** navigator.connection.effectiveType (solo Chromium). */
  effectiveType?: string;
}

export interface TierDecision {
  tier: Tier;
  /** Por qué, en palabras para la caja de diagnóstico del prototipo. */
  reasons: string[];
}

/** Ancho mínimo en que existe el mega menú (debajo de 1025 px va el menú móvil). */
export const DESKTOP_MIN_WIDTH = 1025;

function cap(current: Tier, max: Tier): Tier {
  return TIERS.indexOf(current) > TIERS.indexOf(max) ? max : current;
}

export function lower(tier: Tier): Tier {
  return TIERS[Math.max(0, TIERS.indexOf(tier) - 1)];
}

export function isTier(value: unknown): value is Tier {
  return typeof value === 'string' && (TIERS as readonly string[]).includes(value);
}

/** `?motion=alto|medio|basico` fuerza un nivel (para probar cada uno). */
export function parseOverride(search: string): Tier | null {
  const v = new URLSearchParams(search).get('motion');
  if (!v) return null;
  const norm = v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  return isTier(norm) ? norm : null;
}

export function tierFromSignals(s: TierSignals): TierDecision {
  if (s.reducedMotion) return { tier: 'basico', reasons: ['El sistema pide movimiento reducido'] };
  if (!s.finePointer) return { tier: 'basico', reasons: ['Pantalla táctil: no hay hover'] };
  if (s.viewportWidth < DESKTOP_MIN_WIDTH) {
    return { tier: 'basico', reasons: [`Ventana de ${s.viewportWidth} px: va el menú móvil`] };
  }
  if (s.saveData) return { tier: 'basico', reasons: ['Modo de ahorro de datos activo'] };
  if (s.effectiveType === 'slow-2g' || s.effectiveType === '2g') {
    return { tier: 'basico', reasons: [`Red lenta (${s.effectiveType})`] };
  }

  let tier: Tier = 'alto';
  const reasons: string[] = [];

  if (s.effectiveType === '3g') {
    tier = cap(tier, 'medio');
    reasons.push('Red 3G');
  }
  if (typeof s.cores === 'number' && s.cores > 0) {
    if (s.cores <= 2) return { tier: 'basico', reasons: [`${s.cores} núcleos de CPU`] };
    if (s.cores <= 4) {
      tier = cap(tier, 'medio');
      reasons.push(`${s.cores} núcleos de CPU`);
    } else {
      reasons.push(`${s.cores} núcleos de CPU`);
    }
  }
  if (typeof s.memoryGb === 'number' && s.memoryGb > 0) {
    if (s.memoryGb <= 2) return { tier: 'basico', reasons: [`${s.memoryGb} GB de memoria`] };
    if (s.memoryGb <= 4) {
      tier = cap(tier, 'medio');
      reasons.push(`${s.memoryGb} GB de memoria`);
    } else {
      reasons.push(`${s.memoryGb} GB de memoria o más`);
    }
  } else {
    reasons.push('Memoria no informada por el navegador');
  }
  return { tier, reasons };
}

export interface FrameStats {
  /** Intervalo de refresco de la pantalla en ms (16,7 a 60 Hz; 8,3 a 120 Hz). */
  refreshMs: number;
  /** Mediana de los intervalos medidos. */
  medianMs: number;
  /** Proporción de fotogramas que perdieron dos o más cuadros (> 2,5 × refresco). */
  slowRatio: number;
  /** Fotogramas por segundo efectivos (redondeados). */
  fps: number;
}

/**
 * Resume intervalos entre fotogramas (ms). El refresco se estima con el
 * percentil 10 redondeado a una frecuencia típica, para no confundir una
 * pantalla de 120 Hz con un equipo rápido ni una de 60 Hz con uno lento.
 */
export function frameStats(deltas: number[]): FrameStats | null {
  const d = deltas.filter((x) => Number.isFinite(x) && x > 0 && x < 1000).sort((a, b) => a - b);
  if (d.length < 8) return null;
  const p10 = d[Math.floor(d.length * 0.1)];
  const rates = [240, 165, 144, 120, 90, 75, 60, 50, 30];
  const hz = rates.reduce((best, r) => (Math.abs(1000 / r - p10) < Math.abs(1000 / best - p10) ? r : best), 60);
  const refreshMs = 1000 / hz;
  const medianMs = d[Math.floor(d.length / 2)];
  const slowRatio = d.filter((x) => x > refreshMs * 2.5).length / d.length;
  return { refreshMs, medianMs, slowRatio, fps: Math.round(1000 / medianMs) };
}

/**
 * Ajusta un nivel con la fluidez medida. Solo baja. Un equipo que no llega a
 * ~40 fps reales (o que pierde muchos fotogramas) no recibe la coreografía.
 */
export function tierFromFrames(tier: Tier, stats: FrameStats | null): TierDecision {
  if (!stats) return { tier, reasons: [] };
  const label = `${stats.fps} fps medidos`;
  if (stats.medianMs > 50 || stats.slowRatio > 0.5) {
    return { tier: 'basico', reasons: [`${label}: fluidez muy baja`] };
  }
  if (stats.medianMs > 25 || stats.slowRatio > 0.2) {
    return { tier: cap(tier, 'medio'), reasons: [`${label}: fluidez justa`] };
  }
  return { tier, reasons: [label] };
}

/**
 * Decide con una muestra de `windowMs` tomada con la pestaña visible. Si en
 * esa ventana no alcanzaron a pintarse 8 fotogramas (menos de ~11 fps), no hay
 * estadística posible, y eso mismo es la señal más clara de un equipo lento.
 */
export function tierFromSample(tier: Tier, deltas: number[], windowMs: number): TierDecision {
  const stats = frameStats(deltas);
  if (stats) return tierFromFrames(tier, stats);
  const fps = Math.round(deltas.filter((x) => Number.isFinite(x) && x > 0).length / (windowMs / 1000));
  return { tier: 'basico', reasons: [`${fps} fps medidos: fluidez muy baja`] };
}

/**
 * Durante una animación del nivel alto: si la mediana tarda más del doble del
 * refresco (menos de ~30 fps en 60 Hz) o la mitad de los fotogramas pierde
 * dos cuadros o más, la coreografía es demasiado para este equipo.
 */
export function shouldDowngrade(deltas: number[]): boolean {
  const s = frameStats(deltas);
  if (!s) return false;
  return s.medianMs > s.refreshMs * 2 || s.slowRatio > 0.5;
}

/** Cuánto vale una decisión guardada antes de volver a medir. */
export const TIER_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
export const TIER_CACHE_VERSION = 1;

export interface CachedTier {
  v: number;
  tier: Tier;
  reasons: string[];
  at: number;
}

export function readCachedTier(raw: string | null, now: number): CachedTier | null {
  if (!raw) return null;
  try {
    const c = JSON.parse(raw);
    if (!c || c.v !== TIER_CACHE_VERSION || !isTier(c.tier) || typeof c.at !== 'number') return null;
    if (now - c.at > TIER_CACHE_MS || c.at > now) return null;
    return { v: c.v, tier: c.tier, reasons: Array.isArray(c.reasons) ? c.reasons.map(String) : [], at: c.at };
  } catch {
    return null;
  }
}
