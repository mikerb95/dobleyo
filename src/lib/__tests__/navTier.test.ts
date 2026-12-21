import { describe, it, expect } from 'vitest';
import {
  tierFromSignals,
  tierFromFrames,
  tierFromSample,
  frameStats,
  shouldDowngrade,
  parseOverride,
  readCachedTier,
  lower,
  TIER_CACHE_MS,
  TIER_CACHE_VERSION,
  type TierSignals,
} from '../navTier.ts';

const desktop: TierSignals = {
  reducedMotion: false,
  finePointer: true,
  viewportWidth: 1440,
  cores: 8,
  memoryGb: 8,
};

const frames = (ms: number, n = 30) => Array.from({ length: n }, () => ms);

describe('tierFromSignals', () => {
  it('un escritorio capaz recibe el nivel alto', () => {
    expect(tierFromSignals(desktop).tier).toBe('alto');
  });

  it('movimiento reducido, táctil o ventana angosta van al básico', () => {
    expect(tierFromSignals({ ...desktop, reducedMotion: true }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, finePointer: false }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, viewportWidth: 1024 }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, viewportWidth: 1025 }).tier).toBe('alto');
  });

  it('ahorro de datos y red 2G van al básico; 3G limita al medio', () => {
    expect(tierFromSignals({ ...desktop, saveData: true }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, effectiveType: '2g' }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, effectiveType: 'slow-2g' }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, effectiveType: '3g' }).tier).toBe('medio');
    expect(tierFromSignals({ ...desktop, effectiveType: '4g' }).tier).toBe('alto');
  });

  it('pocos núcleos o poca memoria bajan de nivel', () => {
    expect(tierFromSignals({ ...desktop, cores: 2 }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, cores: 4 }).tier).toBe('medio');
    expect(tierFromSignals({ ...desktop, memoryGb: 2 }).tier).toBe('basico');
    expect(tierFromSignals({ ...desktop, memoryGb: 4 }).tier).toBe('medio');
  });

  it('sin memoria informada (Safari, Firefox) decide la medición de fotogramas', () => {
    const d = tierFromSignals({ ...desktop, memoryGb: undefined });
    expect(d.tier).toBe('alto');
    expect(d.reasons.join(' ')).toMatch(/no informada/);
  });

  it('explica la decisión', () => {
    expect(tierFromSignals({ ...desktop, cores: 4 }).reasons).toContain('4 núcleos de CPU');
  });
});

describe('frameStats y tierFromFrames', () => {
  it('estima el refresco de la pantalla (60 y 120 Hz)', () => {
    expect(frameStats(frames(16.7))!.refreshMs).toBeCloseTo(16.67, 1);
    expect(frameStats(frames(8.3))!.refreshMs).toBeCloseTo(8.33, 1);
  });

  it('con pocas muestras no opina', () => {
    expect(frameStats([16, 16, 16])).toBeNull();
    expect(tierFromFrames('alto', null).tier).toBe('alto');
  });

  it('60 fps sostenidos conservan el nivel', () => {
    expect(tierFromFrames('alto', frameStats(frames(16.7))).tier).toBe('alto');
  });

  it('~30 fps bajan al medio y ~15 fps al básico', () => {
    const justo = [...frames(16.7, 10), ...frames(33.4, 20)];
    expect(tierFromFrames('alto', frameStats(justo)).tier).toBe('medio');
    const lento = [...frames(16.7, 4), ...frames(66, 26)];
    expect(tierFromFrames('alto', frameStats(lento)).tier).toBe('basico');
  });

  it('nunca sube de nivel', () => {
    expect(tierFromFrames('medio', frameStats(frames(8.3))).tier).toBe('medio');
  });

  it('shouldDowngrade detecta una animación que se arrastra', () => {
    expect(shouldDowngrade(frames(16.7))).toBe(false);
    expect(shouldDowngrade([...frames(16.7, 6), ...frames(50, 20)])).toBe(true);
  });
});

describe('tierFromSample', () => {
  it('con muestra suficiente decide como tierFromFrames', () => {
    expect(tierFromSample('alto', frames(16.7, 40), 700).tier).toBe('alto');
    expect(tierFromSample('alto', frames(33.3, 20), 700).tier).toBe('medio');
  });

  it('menos de 8 fotogramas en la ventana es un equipo muy lento', () => {
    const r = tierFromSample('alto', [180, 210, 160, 190], 700);
    expect(r.tier).toBe('basico');
    expect(r.reasons[0]).toMatch(/^6 fps medidos/);
  });

  it('sin ningún fotograma también baja al básico', () => {
    expect(tierFromSample('medio', [], 700).tier).toBe('basico');
  });
});

describe('parseOverride', () => {
  it('acepta los tres niveles, con o sin tilde', () => {
    expect(parseOverride('?motion=alto')).toBe('alto');
    expect(parseOverride('?motion=medio')).toBe('medio');
    expect(parseOverride('?motion=basico')).toBe('basico');
    expect(parseOverride('?motion=B%C3%A1sico')).toBe('basico');
  });

  it('ignora lo demás', () => {
    expect(parseOverride('')).toBeNull();
    expect(parseOverride('?motion=turbo')).toBeNull();
  });
});

describe('readCachedTier', () => {
  const now = 1_800_000_000_000;
  const save = (o: object) => JSON.stringify({ v: TIER_CACHE_VERSION, tier: 'medio', reasons: ['x'], at: now - 1000, ...o });

  it('devuelve una decisión reciente', () => {
    expect(readCachedTier(save({}), now)?.tier).toBe('medio');
  });

  it('descarta lo vencido, lo futuro, otra versión o basura', () => {
    expect(readCachedTier(save({ at: now - TIER_CACHE_MS - 1 }), now)).toBeNull();
    expect(readCachedTier(save({ at: now + 5000 }), now)).toBeNull();
    expect(readCachedTier(save({ v: 999 }), now)).toBeNull();
    expect(readCachedTier(save({ tier: 'turbo' }), now)).toBeNull();
    expect(readCachedTier('{no', now)).toBeNull();
    expect(readCachedTier(null, now)).toBeNull();
  });
});

describe('lower', () => {
  it('baja un nivel sin pasar del básico', () => {
    expect(lower('alto')).toBe('medio');
    expect(lower('medio')).toBe('basico');
    expect(lower('basico')).toBe('basico');
  });
});
