#!/usr/bin/env node
/**
 * Monta el video del hero de la portada a partir del original.
 *
 * Las tomas (inicio, fotogramas, recorte móvil y corrección de color) salen de
 * `src/lib/heroFilm.ts`, la misma tabla que usa la animación: el corte y los
 * capítulos no pueden desalinearse.
 *
 * Genera:
 * - public/assets/vids/hero-film.mp4       1280x720, escritorio
 * - public/assets/vids/hero-film-sm.mp4    480x854, móvil (recorte vertical por toma)
 * - public/assets/img/hero-film.webp       póster de escritorio (primer fotograma)
 * - public/assets/img/hero-film-sm.webp    póster móvil
 *
 * Uso: node scripts/build-hero-video.mjs   (necesita ffmpeg en el PATH)
 */
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { SHOTS, FPS, DURATION } from '../src/lib/heroFilm.ts';

const root = resolve(import.meta.dirname, '..');
const SRC = resolve(root, 'public/assets/vids/hero.mp4');
const OUT = resolve(root, 'public/assets/vids');
const IMG = resolve(root, 'public/assets/img');

/**
 * Cada toma entra como una entrada propia con búsqueda (-ss antes de -i): así
 * ffmpeg solo decodifica sus segundos y no el original entero una vez por toma.
 */
function inputs() {
  // Un margen de 0,3 s: el recorte por fotogramas de abajo fija la duración exacta.
  return SHOTS.flatMap((s) => ['-ss', String(s.src), '-t', (s.frames / FPS + 0.3).toFixed(3), '-i', SRC]);
}

/** Filtro de una toma: 24 fps exactos, duración en fotogramas y el encuadre pedido. */
function segment(i, shot, frameFilter) {
  const parts = [
    'setpts=PTS-STARTPTS',
    `fps=${FPS}`,
    `trim=end_frame=${shot.frames}`,
    'setpts=PTS-STARTPTS',
  ];
  if (shot.eq) parts.push(shot.eq);
  parts.push(frameFilter(shot));
  return `[${i}:v]${parts.join(',')}[s${i}]`;
}

function build(name, frameFilter, crf, maxrate) {
  const graph = [
    ...SHOTS.map((s, i) => segment(i, s, frameFilter)),
    `${SHOTS.map((_, i) => `[s${i}]`).join('')}concat=n=${SHOTS.length}:v=1:a=0,format=yuv420p[v]`,
  ].join(';');
  const out = resolve(OUT, name);
  execFileSync(
    'ffmpeg',
    [
      '-v', 'error', '-y', ...inputs(),
      '-filter_complex', graph, '-map', '[v]', '-an',
      '-c:v', 'libx264', '-preset', 'slow', '-profile:v', 'high', '-crf', String(crf),
      '-maxrate', maxrate, '-bufsize', maxrate.replace(/\d+/, (n) => String(Number(n) * 2)),
      // Un fotograma clave por segundo: saltar de capítulo es inmediato.
      '-g', String(FPS), '-keyint_min', String(FPS), '-sc_threshold', '0',
      '-movflags', '+faststart',
      out,
    ],
    { stdio: 'inherit' }
  );
  return out;
}

const desktop = build('hero-film.mp4', () => 'scale=1280:720:flags=lanczos', 26, '1400k');
// Móvil: recorte 9:16 del cuadro de 1080 px de alto, centrado donde está el
// sujeto de cada toma, y no el centro geométrico de todas.
const mobile = build(
  'hero-film-sm.mp4',
  (s) => {
    const cw = Math.round((1080 * 9) / 16 / 2) * 2; // 608
    const x = Math.round(Math.min(1920 - cw, Math.max(0, s.mobileX * 1920 - cw / 2)));
    return `crop=${cw}:1080:${x}:0,scale=480:854:flags=lanczos`;
  },
  29,
  '600k'
);

for (const [video, img] of [
  [desktop, 'hero-film.webp'],
  [mobile, 'hero-film-sm.webp'],
]) {
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', video, '-frames:v', '1', '-c:v', 'libwebp', '-quality', '72', resolve(IMG, img)], {
    stdio: 'inherit',
  });
}

console.log(`Listo: ${SHOTS.length} tomas, ${DURATION.toFixed(3)} s`);
