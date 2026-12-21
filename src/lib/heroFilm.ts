/**
 * Película del hero de la portada: montaje, capítulos y geometría.
 *
 * Es la única fuente de verdad del corte del video. `scripts/build-hero-video.mjs`
 * monta los archivos con estas mismas tomas (inicio en el original y número de
 * fotogramas), y el script del hero las usa para saber qué toma se ve, en qué
 * capítulo va y hacia dónde apunta cada anotación. Si se cambia una toma aquí,
 * hay que volver a montar el video.
 *
 * Lógica pura, sin DOM: se prueba en `__tests__/heroFilm.test.ts`.
 */

export const FPS = 24;

export type ChapterKey = 'harvest' | 'roast' | 'grind' | 'brew' | 'cup';

export interface Shot {
  /** Clave del texto de la anotación en i18n (`home.hero.shot_<key>`). */
  key: string;
  chapter: ChapterKey;
  /** Segundo de inicio en el original (`public/assets/vids/hero.mp4`). */
  src: number;
  /** Duración en fotogramas a 24 fps (así cada corte cae en un fotograma exacto). */
  frames: number;
  /**
   * Punto que señala la anotación, en coordenadas normalizadas del cuadro
   * original (0..1). `null`: la toma no tiene un detalle a la derecha que
   * valga la pena señalar y la anotación va sin línea.
   */
  anchor: [number, number] | null;
  /** Centro horizontal (0..1) del recorte vertical 9:16 de la versión móvil. */
  mobileX: number;
  /** Corrección de color al montar (la extracción original está lavada). */
  eq?: string;
}

export const SHOTS: readonly Shot[] = [
  { key: 'cherry', chapter: 'harvest', src: 0.3, frames: 108, anchor: [0.67, 0.2], mobileX: 0.58 },
  { key: 'green', chapter: 'harvest', src: 5.6, frames: 100, anchor: [0.74, 0.58], mobileX: 0.62 },
  { key: 'drum', chapter: 'roast', src: 10.5, frames: 100, anchor: [0.79, 0.62], mobileX: 0.7 },
  { key: 'cooling', chapter: 'roast', src: 15.6, frames: 115, anchor: [0.7, 0.62], mobileX: 0.6 },
  { key: 'grinder', chapter: 'grind', src: 22.6, frames: 106, anchor: [0.6, 0.38], mobileX: 0.48 },
  { key: 'grounds', chapter: 'grind', src: 30.4, frames: 106, anchor: [0.68, 0.72], mobileX: 0.62 },
  { key: 'pourover', chapter: 'brew', src: 35.6, frames: 96, anchor: [0.61, 0.52], mobileX: 0.5 },
  { key: 'tamp', chapter: 'brew', src: 48.8, frames: 60, anchor: [0.71, 0.56], mobileX: 0.68 },
  {
    key: 'extraction',
    chapter: 'brew',
    src: 64.4,
    frames: 100,
    anchor: null,
    mobileX: 0.45,
    eq: 'eq=contrast=1.22:brightness=-0.04:saturation=1.15',
  },
  { key: 'latte', chapter: 'cup', src: 69.4, frames: 192, anchor: [0.73, 0.6], mobileX: 0.66 },
];

export const CHAPTERS: readonly ChapterKey[] = ['harvest', 'roast', 'grind', 'brew', 'cup'];

/** Inicio de cada toma en el video montado, en segundos. */
export const SHOT_STARTS: readonly number[] = SHOTS.reduce<number[]>((acc, _s, i) => {
  acc.push(i === 0 ? 0 : acc[i - 1] + SHOTS[i - 1].frames / FPS);
  return acc;
}, []);

export const DURATION = SHOTS.reduce((t, s) => t + s.frames / FPS, 0);

/** Normaliza un tiempo al bucle [0, DURATION). */
export function loopTime(t: number): number {
  if (!Number.isFinite(t)) return 0;
  const m = t % DURATION;
  return m < 0 ? m + DURATION : m;
}

/** Índice de la toma que se ve en el segundo `t` del video montado. */
export function shotAt(t: number): number {
  const lt = loopTime(t);
  // Medio fotograma de tolerancia: el decodificador puede informar un tiempo
  // un pelo antes del corte para el primer fotograma de la toma siguiente.
  const eps = 0.5 / FPS;
  for (let i = SHOTS.length - 1; i >= 0; i--) {
    if (lt + eps >= SHOT_STARTS[i]) return i;
  }
  return 0;
}

export interface ChapterSpan {
  key: ChapterKey;
  start: number;
  end: number;
}

/** Tramo de cada capítulo en el video montado (une sus tomas consecutivas). */
export const CHAPTER_SPANS: readonly ChapterSpan[] = CHAPTERS.map((key) => {
  const idx = SHOTS.map((s, i) => (s.chapter === key ? i : -1)).filter((i) => i >= 0);
  const first = idx[0];
  const last = idx[idx.length - 1];
  return { key, start: SHOT_STARTS[first], end: SHOT_STARTS[last] + SHOTS[last].frames / FPS };
});

/** Capítulo y avance dentro de él (0..1) en el segundo `t`. */
export function chapterAt(t: number): { index: number; progress: number } {
  const lt = loopTime(t);
  const index = CHAPTERS.indexOf(SHOTS[shotAt(lt)].chapter);
  const span = CHAPTER_SPANS[index];
  const progress = Math.min(1, Math.max(0, (lt - span.start) / (span.end - span.start)));
  return { index, progress };
}

/** Segundo de inicio de un capítulo (un fotograma adentro, para no caer en el anterior). */
export function chapterStart(index: number): number {
  return CHAPTER_SPANS[index].start + 1 / FPS;
}

/** "00:07" a partir de segundos. */
export function timecode(t: number): string {
  const s = Math.max(0, Math.floor(t));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export interface Frame {
  /** Tamaño de la caja donde se pinta el video, en px CSS. */
  boxW: number;
  boxH: number;
  /** Tamaño del video en px. */
  vidW: number;
  vidH: number;
  /** Acercamiento extra sobre `object-fit: cover` (1 = cover exacto). */
  zoom?: number;
  /** Corrimiento del cuadro en fracción de la caja (parallax del cursor). */
  shiftX?: number;
  shiftY?: number;
}

/**
 * Lleva un punto del cuadro del video (0..1) a px de la caja, con el mismo
 * recorte de `object-fit: cover`, acercamiento y corrimiento que aplica el
 * shader. Así la línea de la anotación cae sobre lo que señala.
 */
export function coverPoint(u: number, v: number, f: Frame): [number, number] {
  const zoom = f.zoom ?? 1;
  const scale = Math.max(f.boxW / f.vidW, f.boxH / f.vidH) * zoom;
  const w = f.vidW * scale;
  const h = f.vidH * scale;
  const x = (f.boxW - w) / 2 + u * w + (f.shiftX ?? 0) * f.boxW;
  const y = (f.boxH - h) / 2 + v * h + (f.shiftY ?? 0) * f.boxH;
  return [x, y];
}

/** Cuadro del original (`hero.mp4`) y del recorte vertical 9:16 de la versión móvil. */
export const SOURCE_W = 1920;
export const SOURCE_H = 1080;
export const MOBILE_CROP_W = Math.round((SOURCE_H * 9) / 16 / 2) * 2; // 608

/** Borde izquierdo (px del original) del recorte móvil de una toma. */
export function mobileCropX(shot: Shot): number {
  return Math.round(Math.min(SOURCE_W - MOBILE_CROP_W, Math.max(0, shot.mobileX * SOURCE_W - MOBILE_CROP_W / 2)));
}

/**
 * Punto señalado de una toma en el cuadro del video que se está viendo: el
 * original de 16:9 o el recorte móvil. `null` si la toma no señala nada o si
 * el punto queda fuera (o pegado al borde) del recorte.
 */
export function anchorFor(shot: Shot, mobile: boolean): [number, number] | null {
  if (!shot.anchor) return null;
  if (!mobile) return shot.anchor;
  const u = (shot.anchor[0] * SOURCE_W - mobileCropX(shot)) / MOBILE_CROP_W;
  return u < 0.08 || u > 0.92 ? null : [u, shot.anchor[1]];
}
