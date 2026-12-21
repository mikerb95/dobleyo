import { describe, it, expect } from 'vitest';
import { coffeeBranch, leaf, cherry, flower } from '../engraving.ts';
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
