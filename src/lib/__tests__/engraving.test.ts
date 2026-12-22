import { describe, it, expect } from 'vitest';
import { coffeeBranch, compactBranch, compactPaths, leaf, cherry, flower } from '../engraving.ts';
import { mulberry32 } from '../motion/contours.ts';

const allPaths = (pieces: { fills: string[]; outlines: string[]; veins: string[]; hatch: string[] }[]) =>
  pieces.flatMap((p) => [...p.fills, ...p.outlines, ...p.veins, ...p.hatch]);

describe('coffeeBranch', () => {
  const opts = { seed: 7, width: 600, height: 900, nodes: 5 };

  it('es determinista con la misma semilla', () => {
    expect(coffeeBranch(opts)).toEqual(coffeeBranch(opts));
    expect(coffeeBranch({ ...opts, seed: 8 })).not.toEqual(coffeeBranch(opts));
  });

  it('no deja coordenadas inválidas (un NaN corta el trazo en el navegador)', () => {
    for (const seed of [1, 7, 23, 99, 1234]) {
      for (const from of ['top-right', 'top-left'] as const) {
        const paths = allPaths(coffeeBranch({ ...opts, seed, from }));
        expect(paths.length).toBeGreaterThan(50);
        for (const d of paths) {
          expect(d).not.toMatch(/NaN|Infinity|undefined/);
          expect(d).toMatch(/^M-?\d/);
        }
      }
    }
  });

  it('cada pieza tiene relleno y contorno iguales, para tapar lo de atrás', () => {
    for (const p of coffeeBranch(opts)) {
      expect(p.fills.length).toBe(p.outlines.length);
      p.fills.forEach((d, i) => expect(d).toBe(p.outlines[i]));
    }
  });

  it('desde la izquierda es el espejo horizontal: la base entra por el borde izquierdo', () => {
    const right = coffeeBranch({ ...opts, from: 'top-right' });
    const left = coffeeBranch({ ...opts, from: 'top-left' });
    const stemStart = (pieces: typeof right) => {
      const stem = pieces.find((p) => p.hatch.length > 20 && p.veins.length === 0)!;
      return Number(stem.outlines[0].slice(1).split(' ')[0]);
    };
    expect(stemStart(right)).toBeGreaterThan(opts.width);
    expect(stemStart(left)).toBeLessThan(0);
  });
});

describe('piezas sueltas', () => {
  it('la hoja cierra su contorno y sombrea solo un lado', () => {
    const l = leaf({ base: [0, 0], angle: 0, length: 200, width: 80, bend: 0, shade: 1 }, mulberry32(1));
    expect(l.outlines[0].endsWith('Z')).toBe(true);
    expect(l.hatch.length).toBeGreaterThan(10);
    // Con el ángulo 0 el lado 1 queda hacia +y: el achurado no cruza al otro lado.
    const ys = l.hatch.flatMap((d) => d.split(/[ML]/).filter(Boolean).map((p) => Number(p.split(' ')[1])));
    expect(Math.min(...ys)).toBeGreaterThanOrEqual(-0.5);
  });

  it('la cereza deja sin achurar el lado de la luz', () => {
    const c = cherry([0, 0], 30, -Math.PI / 2, mulberry32(2)); // luz desde arriba
    const ys = c.hatch.flatMap((d) => d.split(/[ML]/).filter(Boolean).map((p) => Number(p.split(' ')[1])));
    const avg = ys.reduce((a, b) => a + b, 0) / ys.length;
    expect(avg).toBeGreaterThan(0); // el sombreado cae abajo
  });

  it('la flor tiene cinco pétalos', () => {
    expect(flower([0, 0], 20, 0).outlines).toHaveLength(5);
  });
});

/** Lee un trazo con M, m, l y z (y pares implícitos) y devuelve los subtrazos en absoluto. */
function decode(d: string) {
  const subs: { pts: [number, number][]; closed: boolean }[] = [];
  const tokens = d.match(/[MmLlZz]|-?(?:\d+\.?\d*|\.\d+)/g) ?? [];
  let cmd = '';
  let cur: [number, number] = [0, 0];
  let start: [number, number] = [0, 0];
  for (let i = 0; i < tokens.length; ) {
    const t = tokens[i];
    if (/[MmLlZz]/.test(t)) {
      cmd = t;
      i++;
      if (t === 'z' || t === 'Z') {
        subs[subs.length - 1].closed = true;
        cur = start;
      }
      continue;
    }
    const x = Number(tokens[i]);
    const y = Number(tokens[i + 1]);
    i += 2;
    const rel = cmd === 'm' || cmd === 'l';
    const p: [number, number] = rel ? [cur[0] + x, cur[1] + y] : [x, y];
    if (cmd === 'M' || cmd === 'm') {
      subs.push({ pts: [p], closed: false });
      start = p;
      cmd = cmd === 'm' ? 'l' : 'L';
    } else {
      subs[subs.length - 1].pts.push(p);
    }
    cur = p;
  }
  return subs;
}

describe('serialización compacta', () => {
  const near = (a: [number, number], b: [number, number]) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.11;

  it('conserva los subtrazos, sus extremos y si son cerrados', () => {
    for (const p of coffeeBranch({ seed: 7, width: 600, height: 900, nodes: 5 })) {
      for (const layer of [p.fills, p.outlines, p.veins, p.hatch]) {
        const original = layer.map((d) => ({
          pts: d.replace(/Z$/, '').slice(1).split('L').map((q) => q.split(' ').map(Number) as [number, number]),
          closed: d.endsWith('Z'),
        }));
        const out = decode(compactPaths(layer));
        expect(out).toHaveLength(original.length);
        out.forEach((sub, i) => {
          const o = original[i];
          expect(sub.closed).toBe(o.closed);
          expect(near(sub.pts[0], o.pts[0])).toBe(true);
          if (!o.closed) expect(near(sub.pts[sub.pts.length - 1], o.pts[o.pts.length - 1])).toBe(true);
          // Solo quita puntos: cada punto que queda es uno del original.
          for (const q of sub.pts) expect(o.pts.some((r) => near(q, r))).toBe(true);
        });
      }
    }
  });

  it('no deja números inválidos y pesa mucho menos', () => {
    const opts = { seed: 23, width: 600, height: 900, nodes: 3, from: 'top-left' as const };
    const before = allPaths(coffeeBranch(opts)).join('').length;
    const layers = compactBranch(opts);
    const after = layers.map((l) => l.fill + l.hatch + l.vein + l.line).join('').length;
    expect(layers.map((l) => l.fill + l.hatch + l.vein + l.line).join('')).not.toMatch(/NaN|Infinity|undefined/);
    expect(after).toBeLessThan(before * 0.45);
  });

  it('guarda la rama en memoria por opciones', () => {
    const a = compactBranch({ seed: 7, width: 600, height: 900, nodes: 4 });
    expect(compactBranch({ seed: 7, width: 600, height: 900, nodes: 4 })).toBe(a);
    expect(compactBranch({ seed: 7, width: 600, height: 900, nodes: 5 })).not.toBe(a);
  });
});
