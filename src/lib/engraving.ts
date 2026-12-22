/**
 * Grabado botánico de una rama de cafeto, generado como trazos SVG.
 *
 * Imita un linograbado: contornos firmes, nervaduras y sombreado con líneas
 * paralelas (achurado) solo en el lado de sombra de cada hoja y cereza. Es
 * determinista: la misma semilla da el mismo dibujo en servidor y cliente.
 *
 * Lógica pura (sin DOM): se prueba en src/lib/__tests__/engraving.test.ts.
 */
import { mulberry32 } from './motion/contours.ts';

type Pt = [number, number];

export interface EngravingLayers {
  /** Rellenos opacos (color de la superficie) para que lo de adelante tape lo de atrás. */
  fills: string[];
  /** Contornos firmes. */
  outlines: string[];
  /** Nervaduras, tallitos y detalles medianos. */
  veins: string[];
  /** Achurado de sombra, el trazo más fino. */
  hatch: string[];
}

export interface BranchOptions {
  seed: number;
  /** Ancho y alto del viewBox. */
  width: number;
  height: number;
  /** Pares de hojas a lo largo de la rama. */
  nodes?: number;
  /** Lado desde el que entra la rama: la base queda fuera del lienzo. */
  from?: 'top-right' | 'top-left';
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const fmt = (p: Pt) => `${r1(p[0])} ${r1(p[1])}`;

function polyline(points: Pt[]): string {
  return points.map((p, i) => `${i ? 'L' : 'M'}${fmt(p)}`).join('');
}

function closed(points: Pt[]): string {
  return `${polyline(points)}Z`;
}

function quad(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  return [u * u * a[0] + 2 * u * t * c[0] + t * t * b[0], u * u * a[1] + 2 * u * t * c[1] + t * t * b[1]];
}

function quadTangent(a: Pt, c: Pt, b: Pt, t: number): Pt {
  const dx = 2 * (1 - t) * (c[0] - a[0]) + 2 * t * (b[0] - c[0]);
  const dy = 2 * (1 - t) * (c[1] - a[1]) + 2 * t * (b[1] - c[1]);
  const len = Math.hypot(dx, dy) || 1;
  return [dx / len, dy / len];
}

function cubic(a: Pt, c1: Pt, c2: Pt, b: Pt, t: number): Pt {
  const u = 1 - t;
  const w0 = u * u * u, w1 = 3 * u * u * t, w2 = 3 * u * t * t, w3 = t * t * t;
  return [
    w0 * a[0] + w1 * c1[0] + w2 * c2[0] + w3 * b[0],
    w0 * a[1] + w1 * c1[1] + w2 * c2[1] + w3 * b[1],
  ];
}

/* ------------------------------------------------------------------ hoja -- */

interface LeafSpec {
  base: Pt;
  angle: number;
  length: number;
  width: number;
  /** Curvatura de la nervadura central, en fracción del largo (+/-). */
  bend: number;
  /** Lado con sombra: 1 o -1. */
  shade: 1 | -1;
}

/**
 * Hoja de cafeto: elíptico-lanceolada, punta acuminada y borde ondulado.
 * Devuelve contorno, nervaduras laterales que se curvan hacia la punta y
 * achurado entre nervaduras en la mitad de sombra.
 */
export function leaf(spec: LeafSpec, rand: () => number): EngravingLayers {
  const { base, angle, length, width, bend, shade } = spec;
  const dir: Pt = [Math.cos(angle), Math.sin(angle)];
  const nrm: Pt = [-dir[1], dir[0]];
  const tip: Pt = [base[0] + dir[0] * length, base[1] + dir[1] * length];
  const mid: Pt = [base[0] + dir[0] * length * 0.5 + nrm[0] * length * bend, base[1] + dir[1] * length * 0.5 + nrm[1] * length * bend];

  const N = 48;
  const halfWidth = (t: number) => {
    // Cuerpo ancho en el 45 %, base que se angosta al pecíolo y punta que se afila.
    const body = Math.sin(Math.PI * Math.pow(t, 0.78));
    const acumen = t > 0.82 ? Math.pow(Math.max(0, 1 - (t - 0.82) / 0.18), 1.6) : 1;
    const wave = 1 + 0.045 * Math.sin(t * Math.PI * 9 + 0.6);
    return (width / 2) * body * acumen * wave;
  };
  const at = (t: number, side: number, k = 1): Pt => {
    const p = quad(base, mid, tip, t);
    const tg = quadTangent(base, mid, tip, t);
    const n: Pt = [-tg[1], tg[0]];
    const w = halfWidth(t) * k * side;
    return [p[0] + n[0] * w, p[1] + n[1] * w];
  };

  const left: Pt[] = [];
  const right: Pt[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    left.push(at(t, 1));
    right.push(at(t, -1));
  }
  const outline = closed([...left, ...right.reverse()]);

  const midrib: Pt[] = [];
  for (let i = 0; i <= N; i++) midrib.push(quad(base, mid, tip, (i / N) * 0.97));

  // Nervaduras laterales: salen de la central y suben curvas hacia el borde.
  const veins: string[] = [polyline(midrib)];
  const veinPaths: Record<number, Pt[][]> = { 1: [], [-1]: [] };
  const pairs = 8;
  for (let v = 0; v < pairs; v++) {
    const t0 = 0.1 + (v / pairs) * 0.74 + (rand() - 0.5) * 0.02;
    for (const side of [1, -1]) {
      const pts: Pt[] = [];
      const steps = 10;
      for (let s = 0; s <= steps; s++) {
        const u = s / steps;
        const t = Math.min(0.98, t0 + u * 0.15);
        pts.push(at(t, side, 0.08 + u * 0.8));
      }
      veinPaths[side].push(pts);
      veins.push(polyline(pts));
    }
  }

  // Achurado: entre cada par de nervaduras del lado de sombra, líneas que
  // interpolan las dos vecinas (siguen la forma de la hoja como en un grabado).
  const hatch: string[] = [];
  const sv = veinPaths[shade];
  for (let v = 0; v < sv.length - 1; v++) {
    const a = sv[v], b = sv[v + 1];
    const lines = 3;
    for (let l = 1; l <= lines; l++) {
      const f = l / (lines + 1);
      const pts: Pt[] = [];
      const cut = 0.72 + rand() * 0.18; // no llegan todas al borde: luz en el filo
      for (let s = 0; s < a.length; s++) {
        if (s / (a.length - 1) > cut) break;
        pts.push([a[s][0] + (b[s][0] - a[s][0]) * f, a[s][1] + (b[s][1] - a[s][1]) * f]);
      }
      if (pts.length > 1) hatch.push(polyline(pts));
    }
  }
  // Sombra fina pegada a la nervadura central del lado de sombra.
  const along: Pt[] = [];
  for (let i = 2; i <= N - 6; i++) along.push(at(i / N, shade, 0.06));
  hatch.push(polyline(along));

  // Pecíolo corto.
  const petiole: Pt = [base[0] - dir[0] * length * 0.06, base[1] - dir[1] * length * 0.06];
  veins.push(polyline([petiole, base]));

  return { fills: [outline], outlines: [outline], veins, hatch };
}

/* ---------------------------------------------------------------- cereza -- */

/** Tramo de la recta horizontal de altura y (coordenadas locales) dentro de un círculo. */
function chordInCircle(cx: number, cy: number, r: number, y: number): [number, number] | null {
  const dy = y - cy;
  if (Math.abs(dy) >= r) return null;
  const dx = Math.sqrt(r * r - dy * dy);
  return [cx - dx, cx + dx];
}

/**
 * Cereza de café: contorno, ombligo (la corona del cáliz) y achurado en media
 * luna: las líneas cubren el círculo menos un círculo de luz desplazado.
 */
export function cherry(center: Pt, r: number, lightAngle: number, rand: () => number): EngravingLayers {
  const [cx, cy] = center;
  const outlinePts: Pt[] = [];
  const squash = 0.92 + rand() * 0.06; // levemente ovalada
  const rot = rand() * Math.PI;
  for (let i = 0; i < 40; i++) {
    const a = (i / 40) * Math.PI * 2;
    const x = Math.cos(a) * r, y = Math.sin(a) * r * squash;
    outlinePts.push([cx + x * Math.cos(rot) - y * Math.sin(rot), cy + x * Math.sin(rot) + y * Math.cos(rot)]);
  }
  const outline = closed(outlinePts);

  // Achurado diagonal en coordenadas rotadas 35°.
  const ha = -0.6;
  const cos = Math.cos(ha), sin = Math.sin(ha);
  const toWorld = (x: number, y: number): Pt => [cx + x * cos - y * sin, cy + x * sin + y * cos];
  const lx = Math.cos(lightAngle - ha) * r * 0.42;
  const ly = Math.sin(lightAngle - ha) * r * 0.42;
  const lr = r * 0.8;
  const hatch: string[] = [];
  const gap = Math.max(1.6, r / 7);
  for (let y = -r + gap * 0.5; y < r; y += gap) {
    const outer = chordInCircle(0, 0, r * 0.94, y);
    if (!outer) continue;
    const inner = chordInCircle(lx, ly, lr, y);
    const segs: [number, number][] = [];
    if (!inner || inner[1] <= outer[0] || inner[0] >= outer[1]) segs.push(outer);
    else {
      if (inner[0] > outer[0]) segs.push([outer[0], inner[0]]);
      if (inner[1] < outer[1]) segs.push([inner[1], outer[1]]);
    }
    for (const [x0, x1] of segs) if (x1 - x0 > r * 0.12) hatch.push(polyline([toWorld(x0, y), toWorld(x1, y)]));
  }

  // Ombligo: anillo pequeño con cinco puntas, opuesto a la luz.
  const ox = cx - Math.cos(lightAngle) * r * 0.55;
  const oy = cy - Math.sin(lightAngle) * r * 0.55;
  const or = r * 0.2;
  const star: Pt[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    const rr = i % 2 ? or * 0.45 : or;
    star.push([ox + Math.cos(a) * rr, oy + Math.sin(a) * rr]);
  }
  return { fills: [outline], outlines: [outline], veins: [closed(star)], hatch };
}

/* ----------------------------------------------------------------- flor -- */

/** Flor de café: cinco pétalos angostos en estrella con una línea central cada uno. */
export function flower(center: Pt, r: number, rot: number): EngravingLayers {
  const outlines: string[] = [];
  const veins: string[] = [];
  const fills: string[] = [];
  for (let i = 0; i < 5; i++) {
    const a = rot + (i / 5) * Math.PI * 2;
    const d: Pt = [Math.cos(a), Math.sin(a)];
    const n: Pt = [-d[1], d[0]];
    const pts: Pt[] = [];
    const steps = 14;
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const w = r * 0.27 * Math.sin(Math.PI * Math.pow(t, 0.62));
      pts.push([center[0] + d[0] * r * t + n[0] * w, center[1] + d[1] * r * t + n[1] * w]);
    }
    for (let s = steps; s >= 0; s--) {
      const t = s / steps;
      const w = r * 0.27 * Math.sin(Math.PI * Math.pow(t, 0.62));
      pts.push([center[0] + d[0] * r * t - n[0] * w, center[1] + d[1] * r * t - n[1] * w]);
    }
    const petal = closed(pts);
    fills.push(petal);
    outlines.push(petal);
    veins.push(polyline([
      [center[0] + d[0] * r * 0.25, center[1] + d[1] * r * 0.25],
      [center[0] + d[0] * r * 0.8, center[1] + d[1] * r * 0.8],
    ]));
  }
  // Estambres: tres trazos cortos que salen del centro.
  for (let i = 0; i < 3; i++) {
    const a = rot + Math.PI / 5 + (i / 3) * Math.PI * 2;
    veins.push(polyline([center, [center[0] + Math.cos(a) * r * 0.42, center[1] + Math.sin(a) * r * 0.42]]));
  }
  return { fills, outlines, veins, hatch: [] };
}

/* ----------------------------------------------------------------- rama -- */

/**
 * Rama completa: tallo que entra desde una esquina superior, pares de hojas
 * opuestas que se achican hacia la punta, racimos de cerezas en las axilas y
 * dos flores cerca del extremo. Devuelve piezas en orden de dibujo (lo de
 * atrás primero): cada pieza pinta su relleno y luego sus trazos, así lo de
 * adelante tapa lo de atrás como en un grabado.
 */
export function coffeeBranch(opts: BranchOptions): EngravingLayers[] {
  const { seed, width: W, height: H, nodes = 5, from = 'top-right' } = opts;
  const rand = mulberry32(seed);
  const flip = from === 'top-left' ? -1 : 1;
  const X = (x: number) => (flip === 1 ? x : W - x);

  // Tallo: cúbica desde fuera del lienzo hasta cerca del centro inferior.
  const a: Pt = [X(W * 1.04), -H * 0.04];
  const c1: Pt = [X(W * 0.78), H * 0.18];
  const c2: Pt = [X(W * 0.62), H * 0.48];
  const b: Pt = [X(W * 0.36), H * 0.9];
  const tangentAt = (t: number): Pt => {
    const p0 = cubic(a, c1, c2, b, Math.max(0, t - 0.01));
    const p1 = cubic(a, c1, c2, b, Math.min(1, t + 0.01));
    const l = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) || 1;
    return [(p1[0] - p0[0]) / l, (p1[1] - p0[1]) / l];
  };
  const scale = Math.min(W, H);

  // Tallo con grosor que disminuye y achurado corto del lado de sombra.
  const stemW = (t: number) => scale * (0.03 - 0.02 * t);
  const sideA: Pt[] = [], sideB: Pt[] = [];
  const stemHatch: string[] = [];
  const S = 60;
  for (let i = 0; i <= S; i++) {
    const t = i / S;
    const p = cubic(a, c1, c2, b, t);
    const tg = tangentAt(t);
    const n: Pt = [-tg[1], tg[0]];
    const w = stemW(t) / 2;
    sideA.push([p[0] + n[0] * w, p[1] + n[1] * w]);
    sideB.push([p[0] - n[0] * w, p[1] - n[1] * w]);
    if (i % 2 === 0 && t < 0.97) {
      stemHatch.push(polyline([
        [p[0] - n[0] * w * 0.15, p[1] - n[1] * w * 0.15],
        [p[0] - n[0] * w * 0.95 + tg[0] * w * 0.6, p[1] - n[1] * w * 0.95 + tg[1] * w * 0.6],
      ]));
    }
  }
  const stemShape = closed([...sideA, ...sideB.reverse()]);

  const leaves: EngravingLayers[] = [];
  const fruit: EngravingLayers[] = [];
  const light = -Math.PI * 0.75; // luz desde arriba a la izquierda

  for (let k = 0; k < nodes; k++) {
    const t = 0.14 + (k / Math.max(1, nodes - 1)) * 0.74;
    const p = cubic(a, c1, c2, b, t);
    const tg = tangentAt(t);
    const stemAngle = Math.atan2(tg[1], tg[0]);
    const size = scale * (0.46 - 0.2 * (k / nodes)) * (0.92 + rand() * 0.14);
    for (const side of [1, -1] as const) {
      const spread = (0.85 + rand() * 0.45) * side;
      let angle = stemAngle + spread;
      // Las hojas cuelgan: se inclinan hacia abajo según qué tan horizontales salen.
      const toDown = Math.atan2(Math.sin(Math.PI / 2 - angle), Math.cos(Math.PI / 2 - angle));
      angle += toDown * 0.3 * Math.abs(Math.cos(angle)) * (0.6 + rand() * 0.6);
      leaves.push(leaf({
        base: p,
        angle,
        length: size,
        width: size * (0.36 + rand() * 0.06),
        bend: 0.07 * side * (rand() > 0.3 ? 1 : -1),
        shade: side === 1 ? -1 : 1,
      }, rand));
    }
    // Racimo de cerezas en la axila, pegadas al tallo.
    if (k > 0) {
      const count = 3 + Math.floor(rand() * 3);
      const cr = scale * (0.042 + rand() * 0.01);
      const n: Pt = [-tg[1], tg[0]];
      for (let c = 0; c < count; c++) {
        const side = c % 2 ? 1 : -1;
        const off = cr * (1.05 + rand() * 0.7);
        const along = (rand() - 0.5) * cr * 2.2;
        const center: Pt = [p[0] + n[0] * off * side + tg[0] * along, p[1] + n[1] * off * side + tg[1] * along];
        const piece = cherry(center, cr, light, rand);
        // Pedúnculo: del nudo al borde de la cereza, no hasta su centro.
        const dl = Math.hypot(center[0] - p[0], center[1] - p[1]) || 1;
        const edge: Pt = [center[0] - ((center[0] - p[0]) / dl) * cr * 0.9, center[1] - ((center[1] - p[1]) / dl) * cr * 0.9];
        piece.veins.unshift(polyline([p, edge]));
        fruit.push(piece);
      }
    }
  }

  // Flores cerca de la punta.
  const flowers: EngravingLayers[] = [];
  for (const [t, dx] of [[0.95, 1], [0.99, -1]] as const) {
    const p = cubic(a, c1, c2, b, t);
    const tg = tangentAt(t);
    const n: Pt = [-tg[1], tg[0]];
    const fr = scale * 0.07;
    const c: Pt = [p[0] + n[0] * fr * 0.9 * dx + tg[0] * fr * 0.6, p[1] + n[1] * fr * 0.9 * dx + tg[1] * fr * 0.6];
    const piece = flower(c, fr, rand() * Math.PI);
    piece.veins.unshift(polyline([p, c]));
    flowers.push(piece);
  }

  // Brote terminal: dos hojas nuevas pequeñas que cierran la punta del tallo.
  const tipT = tangentAt(1);
  const tipAngle = Math.atan2(tipT[1], tipT[0]);
  for (const side of [1, -1] as const) {
    leaves.push(leaf({
      base: b,
      angle: tipAngle + 0.35 * side,
      length: scale * 0.13,
      width: scale * 0.045,
      bend: 0.05 * side,
      shade: side === 1 ? -1 : 1,
    }, rand));
  }

  const stemPiece: EngravingLayers = { fills: [stemShape], outlines: [stemShape], veins: [], hatch: stemHatch };
  return [...leaves, stemPiece, ...fruit, ...flowers];
}

/* ── Serialización compacta ──────────────────────────────────────────────────
   El grabado va en línea en el HTML de cada página que lo usa, así que el peso
   importa: cada pieza tiene decenas de trazos y cada trazo decenas de puntos.
   Aquí se une cada capa de una pieza en un solo <path>, se quitan los puntos
   que no cambian el dibujo (Ramer-Douglas-Peucker con tolerancia de una
   fracción de píxel) y se escriben coordenadas relativas. El dibujo queda
   igual y el HTML pesa una fracción. */

type Sub = { pts: Pt[]; closed: boolean };

function parsePath(d: string): Sub[] {
  const subs: Sub[] = [];
  let cur: Sub | null = null;
  for (const [, cmd, args] of d.matchAll(/([MLZ])([^MLZ]*)/g)) {
    if (cmd === 'Z') {
      if (cur) cur.closed = true;
      continue;
    }
    if (cmd === 'M' || !cur) {
      cur = { pts: [], closed: false };
      subs.push(cur);
    }
    const [x, y] = args.trim().split(/[\s,]+/).map(Number);
    cur.pts.push([x, y]);
  }
  return subs;
}

/** Ramer-Douglas-Peucker: conserva los puntos que se alejan más de `eps` de la cuerda. */
function simplify(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  let far = 0;
  let idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = len < 1e-9
      ? Math.hypot(p[0] - a[0], p[1] - a[1])
      : Math.abs(dy * p[0] - dx * p[1] + b[0] * a[1] - b[1] * a[0]) / len;
    if (d > far) { far = d; idx = i; }
  }
  if (far <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

/** Número con un decimal y sin cero inicial: 0.5 → .5, -0.5 → -.5. */
function num(n: number): string {
  const r = Math.round(n * 10) / 10;
  if (r === 0) return '0';
  return String(r).replace(/^(-?)0\./, '$1.');
}

/** Par de números: el signo menos ya sirve de separador. */
function pair(x: number, y: number): string {
  const sy = num(y);
  return num(x) + (sy[0] === '-' ? '' : ' ') + sy;
}

/**
 * Une varios trazos absolutos (M, L, Z) en uno solo, simplificado y con
 * coordenadas relativas. `eps` es la tolerancia en unidades del viewBox.
 */
export function compactPaths(ds: string[], eps = 0.2): string {
  let out = '';
  let cur: Pt = [0, 0];
  for (const sub of ds.flatMap(parsePath)) {
    let pts = sub.closed ? simplify([...sub.pts, sub.pts[0]], eps).slice(0, -1) : simplify(sub.pts, eps);
    if (sub.closed && pts.length < 3) pts = sub.pts;
    if (!pts.length) continue;
    // Se redondea antes de restar, así lo relativo no acumula error.
    const r = pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10] as Pt);
    out += out ? `m${pair(r[0][0] - cur[0], r[0][1] - cur[1])}` : `M${pair(r[0][0], r[0][1])}`;
    if (r.length > 1) {
      out += 'l';
      for (let i = 1; i < r.length; i++) {
        const seg = pair(r[i][0] - r[i - 1][0], r[i][1] - r[i - 1][1]);
        out += i > 1 && seg[0] !== '-' ? ` ${seg}` : seg;
      }
    }
    if (sub.closed) {
      out += 'z';
      cur = r[0];
    } else {
      cur = r[r.length - 1];
    }
  }
  return out;
}

export interface CompactLayers {
  fill: string;
  hatch: string;
  vein: string;
  line: string;
}

const branchCache = new Map<string, CompactLayers[]>();

/**
 * La rama lista para pintar: una entrada por pieza, en orden de dibujo, con
 * cada capa en un solo trazo. Se guarda en memoria por opciones: las páginas
 * con render en el servidor no la recalculan en cada visita.
 */
export function compactBranch(opts: BranchOptions): CompactLayers[] {
  const key = JSON.stringify([opts.seed, opts.width, opts.height, opts.nodes ?? 5, opts.from ?? 'top-right']);
  let layers = branchCache.get(key);
  if (!layers) {
    layers = coffeeBranch(opts).map((p) => ({
      fill: compactPaths(p.fills),
      hatch: compactPaths(p.hatch),
      vein: compactPaths(p.veins),
      line: compactPaths(p.outlines),
    }));
    branchCache.set(key, layers);
  }
  return layers;
}
