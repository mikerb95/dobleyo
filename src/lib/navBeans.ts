/**
 * Física de los granos del header (nivel alto). Sin DOM: el canvas solo dibuja
 * lo que estas funciones calculan, y las pruebas fijan el comportamiento.
 *
 * Cada grano tiene un sitio en reposo y un resorte que lo lleva hacia su
 * objetivo. El objetivo suma dos campos:
 * - el cursor, que empuja los granos cercanos (como la navbar actual);
 * - el telón: al abrir un panel, los granos se apartan hacia los lados desde
 *   el botón y dejan un hueco por el que baja el panel.
 * Con amortiguación por debajo de la crítica, los granos llegan con un rebote
 * leve y giran según cuánto se desplazan, así se sienten como objetos.
 */

export interface Bean {
  /** Sitio en reposo, en px del lienzo. */
  hx: number;
  hy: number;
  /** Lado en px y escala, como la navbar actual (16 a 40 px, 0,8 a 1,4). */
  size: number;
  scale: number;
  /** Giro en reposo, en radianes. */
  rot: number;
  /** Azar propio del grano (0 a 1): fuerza, rigidez, separación. */
  rand: number;
  /** Desplazamiento actual y velocidad (px y px/s), giro extra (rad). */
  x: number;
  y: number;
  vx: number;
  vy: number;
  a: number;
  va: number;
}

export interface Gap {
  /** Centro del botón, en px del lienzo. */
  center: number;
  /** Medio ancho del hueco. */
  half: number;
  /** Apertura de 0 a 1 (se anima). */
  open: number;
}

export interface Field {
  pointer: { x: number; y: number } | null;
  gap: Gap | null;
}

/** Azar determinista: los granos quedan en el mismo sitio en cada página. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Un grano cada ~21 px de ancho: 68 en 1440 px, la densidad de hoy. */
export function beanCount(width: number): number {
  return Math.max(24, Math.min(110, Math.round(width / 21)));
}

export function layoutBeans(width: number, height: number, seed = 7): Bean[] {
  const rnd = mulberry32(seed);
  const n = beanCount(width);
  const beans: Bean[] = [];
  for (let i = 0; i < n; i++) {
    const xPct = 0.04 + rnd() * 0.92;
    const yPct = 0.08 + rnd() * 0.84;
    const rotDeg = -40 + rnd() * 80;
    const scale = 0.8 + rnd() * 0.6;
    const size = 16 + rnd() * 16 + (rnd() < 0.15 ? 8 : 0);
    beans.push({
      hx: xPct * width,
      hy: yPct * height,
      size,
      scale,
      rot: (rotDeg * Math.PI) / 180,
      rand: rnd(),
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      a: 0,
      va: 0,
    });
  }
  return beans;
}

export const POINTER_RADIUS = 140;
/** Ancho de la zona que se comprime a cada lado del hueco. */
export const GAP_SPREAD = 220;

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

export function target(b: Bean, f: Field): { tx: number; ty: number; ta: number } {
  let tx = 0;
  let ty = 0;
  let ta = 0;

  if (f.gap && f.gap.open > 0.001) {
    const { center, half, open } = f.gap;
    const d = b.hx - center;
    const ad = Math.abs(d);
    const dir = d === 0 ? (b.rand < 0.5 ? -1 : 1) : Math.sign(d);
    // Los cercanos al botón se mueven primero: escalonado sin temporizadores.
    const o = clamp01(open * 1.35 - 0.35 * Math.min(1, ad / (half + GAP_SPREAD)));
    // Fuera del hueco, con un margen propio para que el borde no sea una fila.
    const edge = half + 10 + b.rand * 28;
    const clear = Math.max(0, edge - ad);
    // Compresión: los de al lado ceden un poco, como una cortina.
    const squeeze = 16 * Math.max(0, 1 - Math.max(0, ad - half) / GAP_SPREAD);
    const push = (clear + squeeze) * o;
    tx += dir * push;
    const inside = ad < edge ? 1 : 0.3;
    ty += (b.rand - 0.5) * 14 * o * inside;
    ta += dir * 0.55 * (0.5 + b.rand) * o * inside;
  }

  if (f.pointer) {
    const bx = b.hx + tx;
    const by = b.hy + ty;
    const dx = bx - f.pointer.x;
    const dy = by - f.pointer.y;
    const dist = Math.hypot(dx, dy) || 0.0001;
    const falloff = Math.max(0, POINTER_RADIUS - dist) / POINTER_RADIUS;
    if (falloff > 0) {
      const strength = (26 + b.rand * 22) * falloff;
      tx += (dx / dist) * strength;
      ty += (dy / dist) * strength;
      ta += (dx / dist) * 0.25 * falloff;
    }
  }

  return { tx, ty, ta };
}

/** Rigidez y amortiguación (ζ ≈ 0,65: llega con un rebote leve). */
export const STIFFNESS = 170;
export const DAMPING = 17;
const MAX_SUBSTEP = 1 / 60;

/**
 * Avanza la simulación `dt` segundos. Devuelve true si algo sigue en
 * movimiento: cuando todo reposa, el canvas deja de pedir fotogramas.
 */
export function step(beans: Bean[], f: Field, dt: number): boolean {
  const total = Math.min(Math.max(dt, 0), 0.1);
  const n = Math.max(1, Math.ceil(total / MAX_SUBSTEP));
  const h = total / n;
  let moving = false;
  for (const b of beans) {
    const { tx, ty, ta } = target(b, f);
    const k = STIFFNESS * (0.8 + b.rand * 0.4);
    const c = DAMPING * (0.9 + b.rand * 0.2);
    for (let i = 0; i < n; i++) {
      b.vx += (k * (tx - b.x) - c * b.vx) * h;
      b.vy += (k * (ty - b.y) - c * b.vy) * h;
      b.va += (k * (ta - b.a) - c * b.va) * h;
      b.x += b.vx * h;
      b.y += b.vy * h;
      b.a += b.va * h;
    }
    if (
      Math.abs(b.vx) > 1 || Math.abs(b.vy) > 1 || Math.abs(b.va) > 0.01 ||
      Math.abs(tx - b.x) > 0.25 || Math.abs(ty - b.y) > 0.25 || Math.abs(ta - b.a) > 0.004
    ) {
      moving = true;
    }
  }
  return moving;
}

/** Acerca la apertura del hueco a su objetivo (suave e independiente del fps). */
export function approach(current: number, goal: number, dt: number, rate = 9): number {
  const next = current + (goal - current) * (1 - Math.exp(-rate * Math.max(0, dt)));
  return Math.abs(goal - next) < 0.002 ? goal : next;
}
