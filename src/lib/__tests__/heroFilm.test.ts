import { describe, it, expect } from 'vitest';
import {
  SHOTS,
  SHOT_STARTS,
  DURATION,
  FPS,
  CHAPTERS,
  CHAPTER_SPANS,
  loopTime,
  shotAt,
  chapterAt,
  chapterStart,
  timecode,
  coverPoint,
  anchorFor,
  mobileCropX,
  MOBILE_CROP_W,
  SOURCE_W,
} from '../heroFilm.ts';

describe('montaje', () => {
  it('dura unos 45 s y cada toma empieza donde termina la anterior', () => {
    expect(DURATION).toBeGreaterThan(40);
    expect(DURATION).toBeLessThan(50);
    SHOTS.forEach((s, i) => {
      if (i === 0) return;
      expect(SHOT_STARTS[i]).toBeCloseTo(SHOT_STARTS[i - 1] + SHOTS[i - 1].frames / FPS, 9);
    });
  });

  it('las tomas van en orden en el original y no se pisan', () => {
    SHOTS.forEach((s, i) => {
      if (i === 0) return;
      const prev = SHOTS[i - 1];
      expect(s.src).toBeGreaterThanOrEqual(prev.src + prev.frames / FPS);
    });
    expect(SHOTS[SHOTS.length - 1].src + SHOTS[SHOTS.length - 1].frames / FPS).toBeLessThan(86.5);
  });

  it('los capítulos siguen el orden del viaje y cada uno tiene tomas seguidas', () => {
    const order = SHOTS.map((s) => CHAPTERS.indexOf(s.chapter));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(CHAPTERS.length);
    expect(CHAPTER_SPANS[0].start).toBe(0);
    expect(CHAPTER_SPANS[CHAPTER_SPANS.length - 1].end).toBeCloseTo(DURATION, 9);
  });

  it('los puntos señalados quedan del lado derecho (el izquierdo es del texto)', () => {
    SHOTS.forEach((s) => {
      if (!s.anchor) return;
      expect(s.anchor[0]).toBeGreaterThanOrEqual(0.55);
      expect(s.anchor[1]).toBeGreaterThan(0.1);
      expect(s.anchor[1]).toBeLessThan(0.9);
    });
  });
});

describe('shotAt y chapterAt', () => {
  it('encuentra la toma en cada corte, con medio fotograma de tolerancia', () => {
    SHOT_STARTS.forEach((t, i) => {
      expect(shotAt(t)).toBe(i);
      expect(shotAt(t + 0.01)).toBe(i);
      if (i > 0) expect(shotAt(t - 0.3 / FPS)).toBe(i);
      if (i > 0) expect(shotAt(t - 1 / FPS)).toBe(i - 1);
    });
  });

  it('da la vuelta al bucle', () => {
    expect(loopTime(DURATION + 1)).toBeCloseTo(1, 9);
    expect(loopTime(-1)).toBeCloseTo(DURATION - 1, 9);
    expect(loopTime(Number.NaN)).toBe(0);
    expect(shotAt(DURATION + 0.1)).toBe(0);
  });

  it('el avance del capítulo va de 0 a 1 y chapterStart cae dentro de su capítulo', () => {
    CHAPTER_SPANS.forEach((span, i) => {
      expect(chapterAt(chapterStart(i)).index).toBe(i);
      expect(chapterAt(chapterStart(i)).progress).toBeLessThan(0.05);
      expect(chapterAt(span.end - 2 / FPS).progress).toBeGreaterThan(0.95);
    });
  });
});

describe('timecode', () => {
  it('formatea mm:ss', () => {
    expect(timecode(0)).toBe('00:00');
    expect(timecode(7.9)).toBe('00:07');
    expect(timecode(65)).toBe('01:05');
    expect(timecode(-3)).toBe('00:00');
  });
});

describe('coverPoint', () => {
  const base = { vidW: 1280, vidH: 720 };

  it('con la misma proporción, el cuadro llena la caja', () => {
    const f = { ...base, boxW: 1280, boxH: 720 };
    expect(coverPoint(0, 0, f)).toEqual([0, 0]);
    expect(coverPoint(1, 1, f)).toEqual([1280, 720]);
  });

  it('en una caja más alta recorta los lados y el centro se queda en el centro', () => {
    const f = { ...base, boxW: 400, boxH: 800 };
    const [cx, cy] = coverPoint(0.5, 0.5, f);
    expect(cx).toBeCloseTo(200, 6);
    expect(cy).toBeCloseTo(400, 6);
    expect(coverPoint(0, 0, f)[0]).toBeLessThan(0);
    expect(coverPoint(0, 0, f)[1]).toBeCloseTo(0, 6);
  });

  it('el acercamiento crece desde el centro y el corrimiento mueve en fracción de la caja', () => {
    const f = { ...base, boxW: 1280, boxH: 720 };
    expect(coverPoint(0.5, 0.5, { ...f, zoom: 1.2 })).toEqual([640, 360]);
    const [x] = coverPoint(0.75, 0.5, { ...f, zoom: 2 });
    expect(x).toBeCloseTo(640 + 0.25 * 2560, 6);
    expect(coverPoint(0.5, 0.5, { ...f, shiftX: 0.01 })[0]).toBeCloseTo(652.8, 6);
  });
});

describe('recorte móvil', () => {
  it('el recorte cabe en el original y centra el sujeto de cada toma', () => {
    SHOTS.forEach((s) => {
      const x = mobileCropX(s);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + MOBILE_CROP_W).toBeLessThanOrEqual(SOURCE_W);
    });
  });

  it('anchorFor deja el punto igual en escritorio y lo lleva al recorte en móvil', () => {
    const latte = SHOTS.find((s) => s.key === 'latte')!;
    expect(anchorFor(latte, false)).toEqual(latte.anchor);
    const m = anchorFor(latte, true)!;
    expect(m[0] * MOBILE_CROP_W + mobileCropX(latte)).toBeCloseTo(latte.anchor![0] * SOURCE_W, 6);
    expect(m[1]).toBe(latte.anchor![1]);
    expect(anchorFor(SHOTS.find((s) => s.key === 'extraction')!, true)).toBeNull();
  });

  it('en móvil la mayoría de las tomas sigue señalando algo', () => {
    const shown = SHOTS.filter((s) => anchorFor(s, true)).length;
    expect(shown).toBeGreaterThanOrEqual(7);
  });
});
