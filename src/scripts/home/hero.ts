/**
 * Hero de la portada: la película del café a pantalla completa.
 *
 * Un solo reloj manda: el tiempo del video. De él salen la toma que se ve
 * (`shotAt`), el capítulo y su avance (`chapterAt`), el acercamiento lento de
 * cada toma y el punto que señala la anotación (`coverPoint`, la misma cuenta
 * del shader). Al cambiar de toma, el último cuadro de la anterior se congela
 * y se deshace en granos hacia la nueva, y la anotación se retira y vuelve a
 * trazarse sobre el detalle nuevo.
 *
 * Sin WebGL, el <video> se ve tal cual (cortes secos) y todo lo demás sigue.
 * Sin video (ahorro de datos o error de códec), queda el póster quieto.
 */
import { gsap, ScrollTrigger, SplitText, magnetic, whileVisible, whenIdle, type Piece } from '../motion/core.ts';
import {
  SHOTS,
  SHOT_STARTS,
  FPS,
  shotAt,
  chapterAt,
  chapterStart,
  timecode,
  coverPoint,
  anchorFor,
} from '../../lib/heroFilm.ts';
import { createFilmGl, type FilmGl } from './filmGl.ts';

type VideoWithRvfc = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: { mediaTime: number }) => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

const ZOOM_FROM = 1.04;
const ZOOM_TO = 1.1;
const PARALLAX = 0.012;
const pad = (n: number) => String(n).padStart(2, '0');

export const hero: Piece = (addCleanup) => {
  const root = document.querySelector<HTMLElement>('[data-hero-film]');
  if (!root) return;
  const stage = root.querySelector<HTMLElement>('.hf__stage')!;
  const video = root.querySelector<VideoWithRvfc>('[data-hf-video]');
  const canvas = root.querySelector<HTMLCanvasElement>('[data-hf-canvas]');
  const linePath = root.querySelector<SVGPathElement>('[data-hf-line] path');
  const lineSvg = root.querySelector<SVGElement>('[data-hf-line]');
  const reticle = root.querySelector<HTMLElement>('[data-hf-reticle]');
  const label = root.querySelector<HTMLElement>('[data-hf-label]');
  const labelIdx = root.querySelector<HTMLElement>('[data-hf-idx]');
  const labelName = root.querySelector<HTMLElement>('[data-hf-name]');
  const labelTc = root.querySelector<HTMLElement>('[data-hf-shot-tc]');
  const copy = root.querySelector<HTMLElement>('.hf__copy');
  const chapterBtns = Array.from(root.querySelectorAll<HTMLButtonElement>('[data-hf-chapter]'));
  const fills = chapterBtns.map((b) => b.querySelector<HTMLElement>('.hf__chapter-fill'));
  const tcEl = root.querySelector<HTMLElement>('[data-hf-tc]');
  const playBtn = root.querySelector<HTMLButtonElement>('[data-hf-play]');
  let names: string[] = [];
  try {
    names = JSON.parse(root.dataset.shotNames ?? '[]');
  } catch (_) {
    /* sin nombres, la anotación usa el que pintó el servidor */
  }

  // ── Entrada ──────────────────────────────────────────────────────────────
  const intro = gsap.timeline({ defaults: { ease: 'power3.out' } });
  const title = root.querySelector<HTMLElement>('.hf__title');
  if (title) {
    const split = SplitText.create(title, { type: 'words', mask: 'words' });
    intro.from(split.words, { yPercent: 110, duration: 1.05, stagger: 0.05 }, 0.1);
  }
  intro
    .from('.hf__lead', { y: 16, opacity: 0, duration: 0.8 }, 0.45)
    .from('.hf__actions', { y: 16, opacity: 0, duration: 0.8 }, 0.55)
    .from('.hf__rail', { y: 20, opacity: 0, duration: 0.9 }, 0.6);

  root.querySelectorAll<HTMLElement>('[data-magnetic]').forEach((el) => magnetic(el, addCleanup));

  // ── Video ────────────────────────────────────────────────────────────────
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
  if (!video || conn?.saveData) return;

  // El WebGL (compilar shaders bloquea el hilo principal) y la descarga del
  // video esperan a que la página quede quieta: fuera de la transición de
  // vista y sin competir con lo que pinta la primera pantalla. Mientras
  // tanto se ve el póster, que es un cuadro de la misma película.
  let gl: FilmGl | null = null;
  let glTried = false;
  let started = false;
  let videoOk = false;
  let userPaused = false;
  let visible = false;

  // Invisible hasta que reproduce de verdad: si el navegador no decodifica
  // H.264 pinta un cuadro gris, y es mejor dejar ver el póster del fondo.
  gsap.set(video, { opacity: 0 });

  const syncPlayback = () => {
    if (started && visible && !userPaused) void video.play().catch(() => undefined);
    else video.pause();
  };
  const onPlaying = () => {
    if (videoOk) return;
    videoOk = true;
    ensureGl();
    if (!gl) gsap.to(video, { opacity: 1, duration: 0.8, ease: 'power1.out' });
    chapterBtns.forEach((b) => (b.disabled = false));
    if (playBtn) playBtn.hidden = false;
  };
  const onError = () => {
    videoOk = false;
    gsap.set(video, { opacity: 0 });
    root.classList.remove('is-gl');
    hideNote();
  };
  video.addEventListener('playing', onPlaying);
  video.addEventListener('error', onError, true);
  addCleanup(() => {
    video.removeEventListener('playing', onPlaying);
    video.removeEventListener('error', onError, true);
  });

  // ── Medidas ──────────────────────────────────────────────────────────────
  let boxW = stage.clientWidth;
  let boxH = stage.clientHeight;
  let copyRect = { left: 0, top: 0, right: 0, bottom: 0 };
  let labelW = 0;
  let labelH = 0;
  const measure = () => {
    if (gl) ({ w: boxW, h: boxH } = gl.resize());
    else {
      boxW = stage.clientWidth;
      boxH = stage.clientHeight;
    }
    const s = stage.getBoundingClientRect();
    if (copy) {
      const c = copy.getBoundingClientRect();
      copyRect = { left: c.left - s.left, top: c.top - s.top, right: c.right - s.left, bottom: c.bottom - s.top };
    }
    if (label) {
      labelW = label.offsetWidth;
      labelH = label.offsetHeight;
    }
  };
  measure();
  const ro = new ResizeObserver(measure);
  ro.observe(stage);
  addCleanup(() => ro.disconnect());

  function ensureGl() {
    if (glTried) return;
    glTried = true;
    gl = canvas ? createFilmGl(canvas) : null;
    if (gl) measure();
  }
  whenIdle(() => {
    ensureGl();
    started = true;
    video.preload = 'auto';
    syncPlayback();
  });

  // ── Cursor y scroll ──────────────────────────────────────────────────────
  const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  const shift = { x: 0, y: 0, tx: 0, ty: 0 };
  const mouse = { x: -1, y: -1, tx: -1, ty: -1 };
  if (finePointer) {
    const move = (e: PointerEvent) => {
      const r = stage.getBoundingClientRect();
      const nx = (e.clientX - r.left) / r.width - 0.5;
      const ny = (e.clientY - r.top) / r.height - 0.5;
      shift.tx = -nx * PARALLAX * 2;
      shift.ty = -ny * PARALLAX * 2;
      mouse.tx = e.clientX - r.left;
      mouse.ty = e.clientY - r.top;
      if (mouse.x < 0) {
        mouse.x = mouse.tx;
        mouse.y = mouse.ty;
      }
    };
    const leave = () => {
      shift.tx = 0;
      shift.ty = 0;
      mouse.x = mouse.tx = -1;
    };
    root.addEventListener('pointermove', move);
    root.addEventListener('pointerleave', leave);
    addCleanup(() => {
      root.removeEventListener('pointermove', move);
      root.removeEventListener('pointerleave', leave);
    });
  }
  let scroll = 0;
  ScrollTrigger.create({
    trigger: root,
    start: 'top top',
    end: 'bottom top',
    onUpdate: (self) => (scroll = self.progress),
  });

  // ── Anotación ────────────────────────────────────────────────────────────
  const noteEls = [reticle, label, lineSvg].filter(Boolean) as Element[];
  let noteTl: gsap.core.Timeline | null = null;
  /** 'line': retícula + línea + rótulo; 'label': solo rótulo arriba (sin detalle que señalar). */
  let noteMode: 'line' | 'label' = 'label';

  function hideNote() {
    noteTl?.kill();
    gsap.to(noteEls, { opacity: 0, duration: 0.2 });
  }

  function enterShot(i: number) {
    noteTl?.kill();
    const name = names[i] ?? labelName?.textContent ?? '';
    noteTl = gsap
      .timeline()
      .to(noteEls, { opacity: 0, duration: 0.25, ease: 'power1.in' })
      .call(() => {
        if (labelIdx) labelIdx.textContent = pad(i + 1);
        if (labelTc) labelTc.textContent = timecode(SHOT_STARTS[i]);
        if (labelName) labelName.textContent = name;
        if (label) {
          labelW = label.offsetWidth;
          labelH = label.offsetHeight;
        }
      })
      // La toma nueva termina de aparecer antes de que llegue la nota
      .addLabel('in', 0.75);
    if (noteMode === 'line' && reticle && lineSvg && linePath) {
      noteTl
        .fromTo(reticle, { opacity: 0, scale: 0.2 }, { opacity: 1, scale: 1, duration: 0.5, ease: 'back.out(2)' }, 'in')
        .set(lineSvg, { opacity: 1 }, 'in+=0.2')
        .fromTo(linePath, { drawSVG: '0%' }, { drawSVG: '100%', duration: 0.55, ease: 'power2.inOut' }, 'in+=0.2');
    }
    if (label) {
      noteTl.fromTo(label, { opacity: 0 }, { opacity: 1, duration: 0.4 }, noteMode === 'line' ? 'in+=0.6' : 'in');
      if (labelName) {
        noteTl.to(
          labelName,
          { duration: 0.8, scrambleText: { text: name, chars: 'lowerCase', speed: 0.6, revealDelay: 0.15 } },
          '<'
        );
      }
    }
  }

  // Geometría de la nota: de la retícula sale una diagonal (DX, DY) y luego
  // un tramo horizontal (RUN); el rótulo va a GAP del final de la línea.
  const DX = 36;
  const DY = 52;
  const RUN = 64;
  const GAP = 12;
  const M = 18;
  type Dir = { right: 1 | -1; up: 1 | -1 };
  /** Dirección elegida para la toma actual (null: solo rótulo, sin señalar). */
  let noteDir: Dir | null = null;

  function geometry([ax, ay]: [number, number], d: Dir, lw: number, lh: number) {
    const ex = ax + d.right * DX;
    const ey = ay + d.up * DY;
    const hx = ex + d.right * RUN;
    const lx = d.right > 0 ? hx + GAP : hx - GAP - lw;
    return { ex, ey, hx, lx, ly: ey - lh / 2 };
  }

  /** El rótulo cabe en la caja (sin pisar la barra) y ni él ni la retícula tocan el texto. */
  function fits(anchor: [number, number], d: Dir, lw: number, lh: number): boolean {
    const g = geometry(anchor, d, lw, lh);
    const bottom = boxH - 96; // la barra de capítulos
    if (g.lx < M || g.lx + lw > boxW - M || g.ly < M || g.ly + lh > bottom) return false;
    // La retícula entera dentro de la caja: en pantallas verticales el video
    // horizontal se recorta mucho y el detalle puede quedar en el borde
    if (anchor[1] > bottom || anchor[1] < M + 20 || anchor[0] < M + 20 || anchor[0] > boxW - M - 20) return false;
    const hit = (x0: number, y0: number, x1: number, y1: number, pad: number) =>
      x1 > copyRect.left - pad && x0 < copyRect.right + pad && y1 > copyRect.top - pad && y0 < copyRect.bottom + pad;
    return !hit(g.lx, g.ly, g.lx + lw, g.ly + lh, 20) && !hit(anchor[0] - 20, anchor[1] - 20, anchor[0] + 20, anchor[1] + 20, 24);
  }

  /** Mide el rótulo con el texto de una toma sin tocar el que se ve. */
  function measureLabel(i: number): [number, number] {
    if (!label) return [0, 0];
    const clone = label.cloneNode(true) as HTMLElement;
    clone.style.cssText = 'visibility:hidden;opacity:0;transform:none';
    const set = (sel: string, txt: string) => {
      const el = clone.querySelector<HTMLElement>(sel);
      if (el) el.textContent = txt;
    };
    set('[data-hf-idx]', pad(i + 1));
    set('[data-hf-shot-tc]', timecode(SHOT_STARTS[i]));
    set('[data-hf-name]', names[i] ?? '');
    stage.appendChild(clone);
    const size: [number, number] = [clone.offsetWidth, clone.offsetHeight];
    clone.remove();
    return size;
  }

  /** Elige una vez por toma hacia dónde sale la nota, para que no salte de lado. */
  function chooseDir(i: number, anchor: [number, number] | null, anchorEnd: [number, number] | null): Dir | null {
    if (!anchor || !anchorEnd) return null;
    const [lw, lh] = measureLabel(i);
    const up: 1 | -1 = anchor[1] > boxH * 0.4 ? -1 : 1;
    const tries: Dir[] = [
      { right: 1, up },
      { right: -1, up },
      { right: 1, up: up === 1 ? -1 : 1 },
      { right: -1, up: up === 1 ? -1 : 1 },
    ];
    // Tiene que caber al empezar y al terminar la toma: el acercamiento lento
    // aleja el punto del centro, y en pantallas verticales lo lleva al borde
    return tries.find((d) => fits(anchor, d, lw, lh) && fits(anchorEnd, d, lw, lh)) ?? null;
  }

  // Se escriben en cada cuadro: setters rápidos y solo si el valor cambió
  // (gsap.set crea un tween nuevo cada vez).
  // Se crean en el primer cuadro: crearlos lee el estilo computado y eso no
  // tiene por qué pasar durante el montaje.
  const placer = (el: Element | null) => {
    if (!el) return () => undefined;
    let sx: ((v: number) => void) | null = null;
    let sy: ((v: number) => void) | null = null;
    let lx = NaN;
    let ly = NaN;
    return (x: number, y: number) => {
      sx ??= gsap.quickSetter(el, 'x', 'px') as (v: number) => void;
      sy ??= gsap.quickSetter(el, 'y', 'px') as (v: number) => void;
      const rx = Math.round(x * 10) / 10;
      const ry = Math.round(y * 10) / 10;
      if (rx !== lx) sx((lx = rx));
      if (ry !== ly) sy((ly = ry));
    };
  };
  const placeLabel = placer(label);
  const placeReticle = placer(reticle);

  let lastD = '';
  /** Coloca retícula, línea con codo y rótulo en la dirección elegida. */
  function layoutNote(anchor: [number, number] | null) {
    if (!label) return;
    if (!anchor || !noteDir || !reticle) {
      // Sin detalle que señalar: el rótulo solo, arriba (izquierda en móvil)
      const x = boxW < 768 ? M : boxW - labelW - Math.max(M, boxW * 0.04);
      placeLabel(x, boxW < 768 ? M + 4 : boxH * 0.12);
      return;
    }
    const g = geometry(anchor, noteDir, labelW, labelH);
    const len = Math.hypot(DX, DY);
    // La línea arranca en el borde de la retícula (radio 19), no en su centro
    const sx = anchor[0] + (noteDir.right * DX * 19) / len;
    const sy = anchor[1] + (noteDir.up * DY * 19) / len;
    const d = `M${sx.toFixed(1)} ${sy.toFixed(1)}L${g.ex.toFixed(1)} ${g.ey.toFixed(1)}L${g.hx.toFixed(1)} ${g.ey.toFixed(1)}`;
    if (linePath && d !== lastD) {
      lastD = d;
      linePath.setAttribute('d', d);
    }
    placeReticle(anchor[0], anchor[1]);
    placeLabel(g.lx, g.ly);
  }

  // ── Capítulos ────────────────────────────────────────────────────────────
  let lastSecond = -1;
  let lastChapter = -1;
  const fillSetters = fills.map((f) => {
    if (!f) return null;
    let set: ((v: number) => void) | null = null;
    return (v: number) => (set ??= gsap.quickSetter(f, 'scaleX') as (v: number) => void)(v);
  });
  function updateRail(t: number) {
    const { index, progress } = chapterAt(t);
    if (index !== lastChapter) {
      lastChapter = index;
      chapterBtns.forEach((b, j) => {
        b.classList.toggle('is-active', j === index);
        b.classList.toggle('is-done', j < index);
        if (j === index) b.setAttribute('aria-current', 'step');
        else b.removeAttribute('aria-current');
      });
      fillSetters.forEach((set, j) => set && j !== index && set(j < index ? 1 : 0));
    }
    fillSetters[index]?.(Math.round(progress * 1000) / 1000);
    const sec = Math.floor(t);
    if (sec !== lastSecond && tcEl) {
      lastSecond = sec;
      tcEl.textContent = timecode(t);
    }
  }

  chapterBtns.forEach((btn) => {
    const go = () => {
      const i = Number(btn.dataset.hfChapter);
      if (!Number.isFinite(i) || !videoOk) return;
      video.currentTime = chapterStart(i);
    };
    btn.addEventListener('click', go);
    addCleanup(() => btn.removeEventListener('click', go));
  });

  if (playBtn) {
    const toggle = () => {
      userPaused = !userPaused;
      root.classList.toggle('is-paused', userPaused);
      playBtn.setAttribute('aria-label', (userPaused ? playBtn.dataset.labelPlay : playBtn.dataset.labelPause) ?? '');
      syncPlayback();
    };
    playBtn.addEventListener('click', toggle);
    addCleanup(() => playBtn.removeEventListener('click', toggle));
  }

  // ── Bucle ────────────────────────────────────────────────────────────────
  let current = -1;
  const transition = { mix: 1 };
  const origin = { x: 0, y: 0 };
  let glShown = false;
  // requestVideoFrameCallback avisa de cada cuadro nuevo con su tiempo exacto:
  // se sube a la textura solo entonces, y el corte se detecta en el cuadro justo.
  const hasRvfc = typeof video.requestVideoFrameCallback === 'function';
  let pendingFrame = false;
  let frameTime = 0;
  let rvfcId = 0;
  const onFrame = (_now: number, meta: { mediaTime: number }) => {
    pendingFrame = true;
    frameTime = meta.mediaTime;
    rvfcId = video.requestVideoFrameCallback!(onFrame);
  };
  if (hasRvfc) rvfcId = video.requestVideoFrameCallback!(onFrame);
  addCleanup(() => {
    if (hasRvfc) video.cancelVideoFrameCallback?.(rvfcId);
  });

  const isMobileVideo = () => video.videoHeight > video.videoWidth;
  let lastTick = performance.now();

  const tick = (time: number) => {
    const now = performance.now();
    const dt = now - lastTick;
    lastTick = now;
    if (!videoOk) return;

    // Tiempo del cuadro que se va a pintar. Con requestVideoFrameCallback es
    // el del último cuadro entregado, no currentTime: tras saltar de capítulo
    // currentTime cambia antes de que llegue el cuadro nuevo, y el corte se
    // detectaría sin imagen que congelar.
    let t = video.currentTime;
    let fresh = true;
    if (hasRvfc) {
      fresh = pendingFrame;
      t = frameTime;
      pendingFrame = false;
    }
    const i = shotAt(t);
    const mobile = isMobileVideo();
    const shot = SHOTS[i];

    // Acercamiento lento dentro de la toma y parallax suavizado
    const inShot = Math.min(1, Math.max(0, (t - SHOT_STARTS[i]) / (shot.frames / FPS)));
    const zoom = gl ? ZOOM_FROM + (ZOOM_TO - ZOOM_FROM) * inShot : 1;
    shift.x += (shift.tx - shift.x) * 0.06;
    shift.y += (shift.ty - shift.y) * 0.06;
    if (mouse.tx >= 0) {
      mouse.x += (mouse.tx - mouse.x) * 0.12;
      mouse.y += (mouse.ty - mouse.y) * 0.12;
    }
    const frame = {
      boxW,
      boxH,
      vidW: video.videoWidth || 16,
      vidH: video.videoHeight || 9,
      zoom,
      shiftX: gl ? shift.x : 0,
      shiftY: gl ? shift.y : 0,
    };
    const a = anchorFor(shot, mobile);
    const anchorPx = a ? coverPoint(a[0], a[1], frame) : null;

    if (i !== current) {
      const first = current === -1;
      current = i;
      if (gl && fresh && !first) {
        gl.freeze();
        // Los granos se van primero cerca de lo que la toma nueva señala
        const o = anchorPx ?? [boxW * 0.75, boxH * 0.45];
        origin.x = o[0];
        origin.y = o[1];
        gsap.fromTo(transition, { mix: 0 }, { mix: 1, duration: 1.15, ease: 'power2.inOut' });
      }
      const anchorEnd = a ? coverPoint(a[0], a[1], { ...frame, zoom: gl ? ZOOM_TO : 1 }) : null;
      noteDir = chooseDir(i, anchorPx, anchorEnd);
      noteMode = noteDir ? 'line' : 'label';
      enterShot(i);
    }
    layoutNote(anchorPx);

    if (gl && fresh) gl.upload(video);
    if (gl) {
      gl.draw(
        {
          zoom,
          shiftX: shift.x,
          shiftY: shift.y,
          mix: transition.mix,
          originX: origin.x,
          originY: origin.y,
          time,
          scroll,
          mouseX: mouse.tx >= 0 ? mouse.x : -1,
          mouseY: mouse.y,
          // Debajo de 1024 px el texto va abajo (ver .hf__inner): la sombra también
          mobile: boxW < 1024,
        },
        video.videoWidth,
        video.videoHeight
      );
      gl.sample(dt);
      if (!glShown && video.readyState >= 2) {
        glShown = true;
        root.classList.add('is-gl');
      }
    }
    updateRail(t);
  };

  // Todo corre solo con el hero en pantalla y la pestaña visible.
  let ticking = false;
  whileVisible(
    root,
    () => {
      visible = true;
      syncPlayback();
      if (!ticking) {
        lastTick = performance.now();
        gsap.ticker.add(tick);
      }
      ticking = true;
    },
    () => {
      visible = false;
      syncPlayback();
      if (ticking) gsap.ticker.remove(tick);
      ticking = false;
    },
    addCleanup
  );

  addCleanup(() => {
    noteTl?.kill();
    gl?.destroy();
    gl = null;
    // Cortar la descarga al salir: si no, el video sigue bajando megas que
    // compiten con la página siguiente.
    video.pause();
    video.preload = 'none';
    video.load();
    root.classList.remove('is-gl', 'is-paused');
    chapterBtns.forEach((b) => {
      b.disabled = true;
      b.classList.remove('is-active', 'is-done');
      b.removeAttribute('aria-current');
    });
    if (playBtn) playBtn.hidden = true;
  });
};
