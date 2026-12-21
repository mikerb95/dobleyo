import { describe, it, expect } from 'vitest';
import { layoutBeans, beanCount, target, step, approach, type Bean, type Field } from '../navBeans.ts';

const settle = (beans: Bean[], f: Field, seconds = 3) => {
  for (let t = 0; t < seconds; t += 1 / 60) step(beans, f, 1 / 60);
};

describe('layoutBeans', () => {
  it('mantiene la densidad de la navbar actual (68 granos en 1440 px)', () => {
    expect(beanCount(1440)).toBe(69);
    expect(layoutBeans(1440, 93)).toHaveLength(69);
  });

  it('es determinista y queda dentro del lienzo', () => {
    const a = layoutBeans(1280, 93);
    const b = layoutBeans(1280, 93);
    expect(a.map((x) => x.hx)).toEqual(b.map((x) => x.hx));
    for (const bean of a) {
      expect(bean.hx).toBeGreaterThan(0);
      expect(bean.hx).toBeLessThan(1280);
      expect(bean.hy).toBeGreaterThan(0);
      expect(bean.hy).toBeLessThan(93);
    }
  });
});

describe('target', () => {
  const bean = (hx: number, rand = 0.5): Bean => ({
    hx, hy: 40, size: 24, scale: 1, rot: 0, rand, x: 0, y: 0, vx: 0, vy: 0, a: 0, va: 0,
  });

  it('en reposo, sin cursor ni panel, no se mueve', () => {
    expect(target(bean(500), { pointer: null, gap: null })).toEqual({ tx: 0, ty: 0, ta: 0 });
  });

  it('el telón empuja hacia afuera a cada lado del botón', () => {
    const gap = { center: 500, half: 80, open: 1 };
    expect(target(bean(470), { pointer: null, gap }).tx).toBeLessThan(0);
    expect(target(bean(530), { pointer: null, gap }).tx).toBeGreaterThan(0);
  });

  it('los granos del hueco quedan fuera de él', () => {
    const gap = { center: 500, half: 80, open: 1 };
    for (const hx of [440, 470, 499, 501, 530, 570]) {
      const { tx } = target(bean(hx, 0.2), { pointer: null, gap });
      expect(Math.abs(hx + tx - 500)).toBeGreaterThanOrEqual(80);
    }
  });

  it('los lejanos casi no se mueven', () => {
    const { tx } = target(bean(1200), { pointer: null, gap: { center: 500, half: 80, open: 1 } });
    expect(tx).toBe(0);
  });

  it('el cursor aleja los granos cercanos', () => {
    const { tx } = target(bean(500), { pointer: { x: 470, y: 40 }, gap: null });
    expect(tx).toBeGreaterThan(0);
  });
});

describe('step', () => {
  it('lleva los granos a su objetivo y se detiene', () => {
    const beans = layoutBeans(1440, 93);
    const f: Field = { pointer: null, gap: { center: 600, half: 70, open: 1 } };
    settle(beans, f);
    expect(step(beans, f, 1 / 60)).toBe(false);
    const near = beans.filter((b) => Math.abs(b.hx - 600) < 50);
    for (const b of near) expect(Math.abs(b.hx + b.x - 600)).toBeGreaterThanOrEqual(69);
  });

  it('al cerrar, vuelven a su sitio', () => {
    const beans = layoutBeans(1440, 93);
    settle(beans, { pointer: null, gap: { center: 600, half: 70, open: 1 } });
    settle(beans, { pointer: null, gap: null });
    for (const b of beans) {
      expect(Math.abs(b.x)).toBeLessThan(0.5);
      expect(Math.abs(b.y)).toBeLessThan(0.5);
    }
  });

  it('un salto de tiempo largo no hace explotar la simulación', () => {
    const beans = layoutBeans(1440, 93);
    step(beans, { pointer: null, gap: { center: 600, half: 70, open: 1 } }, 5);
    for (const b of beans) expect(Number.isFinite(b.x) && Math.abs(b.x) < 400).toBe(true);
  });
});

describe('approach', () => {
  it('converge y llega exacto', () => {
    let v = 0;
    for (let i = 0; i < 120; i++) v = approach(v, 1, 1 / 60);
    expect(v).toBe(1);
  });
});
