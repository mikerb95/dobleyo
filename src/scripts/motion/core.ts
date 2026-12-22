/**
 * Núcleo de motion compartido (portada ES y EN, y lo que venga después).
 *
 * - Registra GSAP y sus plugins una sola vez.
 * - Ciclo de vida compatible con ClientRouter: cada pieza se monta en
 *   `astro:page-load` dentro de un gsap.context y se desmonta en
 *   `astro:before-swap` (ScrollTriggers, observers y listeners incluidos).
 * - Fail-open: si el visitante prefiere movimiento reducido, las piezas no se
 *   montan y el HTML del servidor (estado final) queda tal cual.
 * - Solo se monta antes de pintar lo que está en la primera pantalla. Lo de
 *   más abajo (piezas con `root` o partes envueltas en `later`) se arma al
 *   acercarse con el scroll o cuando el navegador queda libre, después de la
 *   transición de vista. Así el cambio de página no espera por secciones que
 *   nadie ve todavía.
 */
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { SplitText } from 'gsap/SplitText';
import { ScrambleTextPlugin } from 'gsap/ScrambleTextPlugin';
import { DrawSVGPlugin } from 'gsap/DrawSVGPlugin';

gsap.registerPlugin(ScrollTrigger, SplitText, ScrambleTextPlugin, DrawSVGPlugin);

export { gsap, ScrollTrigger, SplitText };

export type Cleanup = () => void;
/** Una pieza recibe un registrador de limpiezas para lo que GSAP no revierte solo. */
export type Piece = (addCleanup: (fn: Cleanup) => void) => void;

const pieces: { piece: Piece; root?: string }[] = [];
let ctx: gsap.Context | null = null;
let extra: Cleanup[] = [];
const addCleanup = (fn: Cleanup) => extra.push(fn);

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Registra una pieza. Con `root` (selector del elemento que la contiene
 * entera) la pieza no corre si el elemento no está en la página, y si está
 * fuera de la primera pantalla se monta después (ver `later`). Sin `root`
 * corre siempre al montar: para lo que se ve arriba o toca varias zonas.
 */
export function registerPiece(piece: Piece, root?: string): void {
  pieces.push({ piece, root });
}

// ─── Montaje diferido ──────────────────────────────────────────────────────
// Margen por debajo de la pantalla con el que una sección diferida se arma.
const NEAR_MARGIN = '0px 0px 60% 0px';
// Espera tras asentarse la página (fin de la transición o carga) antes de
// usar el tiempo libre: deja correr sin tirones las entradas de arriba.
const IDLE_AFTER_MS = 1200;

type Lazy = { el: Element; fn: () => void; done: boolean };
let lazies: Lazy[] = [];
let lazyIo: IntersectionObserver | null = null;
let watching = false;
let idleId = 0;
let idleTimer = 0;
let running = false;
// Cambia en cada desmontaje: lo programado para una página no corre en otra.
let generation = 0;
// Fin de la transición de vista de la navegación en curso (ya cumplida en una
// carga normal). Lo diferido no arranca antes: la animación va primero.
let settled: Promise<unknown> = Promise.resolve();

const requestIdle = (cb: () => void): number =>
  'requestIdleCallback' in window ? window.requestIdleCallback(cb, { timeout: 1500 }) : window.setTimeout(cb, 1);
const cancelIdle = (id: number): void => {
  if ('cancelIdleCallback' in window) window.cancelIdleCallback(id);
  else window.clearTimeout(id);
};

/** Corre `fn` dentro del contexto de la página (para que el desmontaje lo revierta). */
function run(fn: () => void): void {
  if (!ctx) return;
  const guarded = () => {
    try {
      fn();
    } catch (err) {
      // Una pieza rota no debe tumbar las demás ni dejar contenido oculto.
      console.error('[motion]', err);
    }
  };
  if (running) guarded();
  else ctx.add(guarded);
}

function runLazy(lazy: Lazy): void {
  if (lazy.done) return;
  lazy.done = true;
  lazyIo?.unobserve(lazy.el);
  run(lazy.fn);
}

/** ¿Se ve ya algo del elemento? (lo que se ve tiene que quedar listo antes de pintar) */
function inFirstView(el: Element): boolean {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < window.innerHeight && (r.width > 0 || r.height > 0);
}

/**
 * Monta `fn` para la sección `el`: en el acto si ya está a la vista (así su
 * estado inicial entra en la primera pintura y no parpadea); si no, cuando se
 * acerca con el scroll o cuando el navegador queda libre, lo que pase antes.
 * Úsese dentro de una pieza para las partes que viven más abajo.
 */
export function later(el: Element | null | undefined, fn: () => void): void {
  if (!el || !ctx) return;
  if (inFirstView(el)) {
    run(fn);
    return;
  }
  const lazy: Lazy = { el, fn, done: false };
  lazies.push(lazy);
  if (watching) lazyIo?.observe(el);
}

/** Empieza a vigilar el scroll para lo diferido (idempotente). */
function watch(): void {
  if (watching || !ctx) return;
  watching = true;
  window.removeEventListener('scroll', watch);
  lazyIo = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const lazy = lazies.find((l) => l.el === entry.target && !l.done);
        if (lazy) runLazy(lazy);
      }
    },
    { rootMargin: NEAR_MARGIN }
  );
  for (const lazy of lazies) if (!lazy.done) lazyIo.observe(lazy.el);
}

/** Arma lo pendiente de arriba hacia abajo, una sección por rato libre. */
function drain(): void {
  const next = lazies.find((l) => !l.done);
  if (!next || !ctx) return;
  idleId = requestIdle(() => {
    runLazy(next);
    drain();
  });
}

let idleJobs: number[] = [];

/**
 * Corre `fn` cuando la página quedó quieta (terminó la transición de vista) y
 * el navegador tiene un rato libre. Para trabajo caro que no cambia la
 * primera pintura (WebGL, descargas grandes). Se cancela al salir.
 */
export function whenIdle(fn: () => void): void {
  if (!ctx) return;
  const gen = generation;
  void settled.then(() => {
    if (gen !== generation) return;
    idleJobs.push(
      requestIdle(() => {
        if (gen === generation) run(fn);
      })
    );
  });
}

function scheduleLazies(): void {
  const gen = generation;
  void settled.then(() => {
    if (gen !== generation || !ctx || !lazies.some((l) => !l.done)) return;
    // Quien hace scroll antes de tiempo no debe encontrar secciones sin armar.
    window.addEventListener('scroll', watch, { passive: true });
    idleTimer = window.setTimeout(() => {
      if (gen !== generation) return;
      watch();
      drain();
    }, IDLE_AFTER_MS);
  });
}

let mounted = false;

function mount(): void {
  // astro:page-load y el arranque directo pueden llegar los dos en la primera
  // carga: montar dos veces revierte a medias transiciones CSS y deja valores
  // finales equivocados. Una página se monta una sola vez hasta el swap.
  if (mounted) return;
  mounted = true;
  if (prefersReducedMotion()) return;
  document.documentElement.classList.add('motion-on');
  // El contexto existe antes de correr las piezas: `later` y `run` lo usan.
  ctx = gsap.context(() => {});
  running = true;
  ctx.add(() => {
    for (const { piece, root } of pieces) {
      if (!root) {
        run(() => piece(addCleanup));
        continue;
      }
      const el = document.querySelector(root);
      if (el) later(el, () => piece(addCleanup));
    }
  });
  running = false;
  scheduleLazies();
  // Las fuentes cambian medidas: recalcular disparadores cuando llegan. Solo
  // si faltaba alguna: tras un cambio de página ya están y el recálculo de
  // todos los disparadores caería dentro de la transición sin cambiar nada.
  if (document.fonts && document.fonts.status !== 'loaded') {
    const gen = generation;
    void document.fonts.ready.then(() => {
      if (gen === generation) ScrollTrigger.refresh();
    });
  }
}

function unmount(): void {
  mounted = false;
  generation++;
  window.removeEventListener('scroll', watch);
  window.clearTimeout(idleTimer);
  cancelIdle(idleId);
  idleJobs.forEach(cancelIdle);
  idleJobs = [];
  lazyIo?.disconnect();
  lazyIo = null;
  lazies = [];
  watching = false;
  extra.forEach((fn) => {
    try {
      fn();
    } catch (_) {
      /* limpieza best-effort */
    }
  });
  extra = [];
  ctx?.revert();
  ctx = null;
  document.documentElement.classList.remove('motion-on');
}

let started = false;
/** Arranca el ciclo de vida. Idempotente: varias entradas pueden llamarlo. */
export function start(): void {
  if (started) return;
  started = true;
  document.addEventListener('astro:page-load', mount);
  document.addEventListener('astro:before-swap', (e) => {
    const vt = (e as Event & { viewTransition?: { finished: Promise<unknown> } }).viewTransition;
    settled = vt ? vt.finished.catch(() => undefined) : Promise.resolve();
    unmount();
  });
  // Si el módulo carga después del primer astro:page-load, montar ya.
  if (document.readyState !== 'loading') queueMicrotask(mount);
}

// ─── Utilidades para las piezas ─────────────────────────────────────────────

/**
 * Reproduce una timeline (o llama a play/pause) solo mientras el elemento está
 * en pantalla y la pestaña visible. Fuera de pantalla no gasta fotogramas.
 */
export function whileVisible(
  el: Element,
  onShow: () => void,
  onHide: () => void,
  addCleanup: (fn: Cleanup) => void,
  rootMargin = '0px'
): void {
  let inView = false;
  const sync = () => (inView && !document.hidden ? onShow() : onHide());
  const io = new IntersectionObserver(
    (entries) => {
      inView = entries.some((e) => e.isIntersecting);
      sync();
    },
    { rootMargin }
  );
  io.observe(el);
  document.addEventListener('visibilitychange', sync);
  addCleanup(() => {
    io.disconnect();
    document.removeEventListener('visibilitychange', sync);
    onHide();
  });
}

/** Timeline (o tween) en bucle que solo corre en pantalla. */
export function loopWhileVisible(el: Element, tl: gsap.core.Animation, addCleanup: (fn: Cleanup) => void): void {
  tl.pause();
  whileVisible(el, () => tl.play(), () => tl.pause(), addCleanup);
}

/** Alto del header fijo (y la barra superior si está), para no fijar secciones debajo de él. */
export function headerOffset(): number {
  const header = document.querySelector('.site-header');
  return header ? Math.max(0, header.getBoundingClientRect().bottom) : 0;
}

/**
 * Botón magnético: la píldora sigue al cursor y el texto interior se mueve un
 * 45 % de eso (dos capas, sensación de volumen). Solo con puntero fino.
 */
export function magnetic(el: HTMLElement, addCleanup: (fn: Cleanup) => void, strength = 0.35): void {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  const inner = el.querySelector<HTMLElement>('[data-magnetic-inner]');
  const xTo = gsap.quickTo(el, 'x', { duration: 0.5, ease: 'power3.out' });
  const yTo = gsap.quickTo(el, 'y', { duration: 0.5, ease: 'power3.out' });
  const ixTo = inner ? gsap.quickTo(inner, 'x', { duration: 0.5, ease: 'power3.out' }) : null;
  const iyTo = inner ? gsap.quickTo(inner, 'y', { duration: 0.5, ease: 'power3.out' }) : null;

  const move = (e: PointerEvent) => {
    const r = el.getBoundingClientRect();
    // El centro se mide sin la traslación propia; si no, el botón se
    // retroalimenta y tiembla.
    const cx = r.left + r.width / 2 - (gsap.getProperty(el, 'x') as number);
    const cy = r.top + r.height / 2 - (gsap.getProperty(el, 'y') as number);
    const dx = (e.clientX - cx) * strength;
    const dy = (e.clientY - cy) * strength;
    xTo(dx);
    yTo(dy);
    ixTo?.(dx * 0.45);
    iyTo?.(dy * 0.45);
  };
  const leave = () => {
    xTo(0);
    yTo(0);
    ixTo?.(0);
    iyTo?.(0);
  };
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerleave', leave);
  addCleanup(() => {
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerleave', leave);
  });
}

/**
 * Luz que sigue al cursor en una rejilla de tarjetas: un solo listener escribe
 * --fx/--fy en cada tarjeta, así el halo asoma también en las vecinas.
 */
export function cursorLight(grid: HTMLElement, cardSelector: string, addCleanup: (fn: Cleanup) => void): void {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let raf = 0;
  const move = (e: PointerEvent) => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      // Se consultan en cada movimiento: hay rejillas que se repintan al filtrar
      for (const card of grid.querySelectorAll<HTMLElement>(cardSelector)) {
        const r = card.getBoundingClientRect();
        card.style.setProperty('--fx', `${e.clientX - r.left}px`);
        card.style.setProperty('--fy', `${e.clientY - r.top}px`);
      }
    });
  };
  grid.addEventListener('pointermove', move);
  grid.classList.add('has-cursor-light');
  addCleanup(() => {
    cancelAnimationFrame(raf);
    grid.removeEventListener('pointermove', move);
    grid.classList.remove('has-cursor-light');
  });
}

/**
 * Entrada escalonada de los hijos de una rejilla. `clearProps` devuelve el
 * control al CSS de hover al terminar (si no, el transform de GSAP pisa el
 * :hover que levanta la tarjeta).
 */
export function gridEntrance(grid: Element, children?: Element[]): void {
  const items = children ?? Array.from(grid.children);
  if (!items.length) return;
  gsap.set(items, { y: 28, opacity: 0 });
  ScrollTrigger.create({
    trigger: grid,
    start: 'top 85%',
    once: true,
    onEnter: () =>
      gsap.to(items, {
        y: 0,
        opacity: 1,
        duration: 0.8,
        ease: 'power3.out',
        stagger: 0.09,
        clearProps: 'transform,opacity',
      }),
  });
}

/**
 * Odómetro: cada dígito es una columna con la tira 0-9 repetida dos veces y
 * se desplaza hasta su valor con expo.out y retraso por columna. El texto
 * original queda en aria-label.
 */
export function odometer(el: HTMLElement, delay = 0): gsap.core.Timeline | null {
  const text = el.dataset.odometer ?? el.textContent ?? '';
  if (!/\d/.test(text)) return null;
  el.setAttribute('aria-label', text);
  el.textContent = '';
  el.classList.add('odo');
  const tl = gsap.timeline({ paused: true, delay });
  let col = 0;
  for (const ch of text) {
    if (!/\d/.test(ch)) {
      const s = document.createElement('span');
      s.className = 'odo__sep';
      s.setAttribute('aria-hidden', 'true');
      s.textContent = ch;
      el.appendChild(s);
      continue;
    }
    const wrap = document.createElement('span');
    wrap.className = 'odo__col';
    wrap.setAttribute('aria-hidden', 'true');
    const strip = document.createElement('span');
    strip.className = 'odo__strip';
    strip.textContent = '01234567890123456789';
    wrap.appendChild(strip);
    el.appendChild(wrap);
    const digit = Number(ch);
    const final = -((10 + digit) / 20) * 100;
    // Arranca mostrando el valor real; solo rueda desde 0 cuando se reproduce.
    gsap.set(strip, { yPercent: final });
    tl.fromTo(
      strip,
      { yPercent: 0 },
      { yPercent: final, duration: 1.6, ease: 'expo.out', immediateRender: false },
      col * 0.08
    );
    col++;
  }
  return tl;
}

/**
 * Odómetro en vivo para una cifra que cambia (un total que se recalcula). El
 * elemento original sigue siendo la fuente de verdad: otro script le cambia el
 * texto y aquí se observa ese cambio. Queda oculto a la vista pero no a los
 * lectores de pantalla; lo que se ve es una copia con columnas que ruedan del
 * dígito anterior al nuevo.
 */
export function liveOdometer(source: HTMLElement, addCleanup: (fn: Cleanup) => void): void {
  const view = document.createElement('span');
  view.className = 'odo odo-live';
  view.setAttribute('aria-hidden', 'true');
  source.after(view);
  source.classList.add('odo-source');
  let shape = '';

  const render = () => {
    const text = (source.textContent ?? '').trim();
    // Misma forma (dígitos y separadores en las mismas posiciones): se ruedan
    // las columnas existentes. Si cambia, se rearma desde cero.
    const nextShape = text.replace(/\d/g, '0');
    if (nextShape !== shape) {
      shape = nextShape;
      view.textContent = '';
      for (const ch of text) {
        if (!/\d/.test(ch)) {
          const s = document.createElement('span');
          s.className = 'odo__sep';
          s.textContent = ch;
          view.appendChild(s);
          continue;
        }
        const col = document.createElement('span');
        col.className = 'odo__col';
        const strip = document.createElement('span');
        strip.className = 'odo__strip';
        strip.textContent = '0123456789';
        col.appendChild(strip);
        view.appendChild(col);
      }
    }
    const strips = Array.from(view.querySelectorAll<HTMLElement>('.odo__strip'));
    const digits = text.replace(/\D/g, '');
    strips.forEach((strip, i) => {
      gsap.to(strip, {
        yPercent: -(Number(digits[i]) / 10) * 100,
        duration: 1.1,
        ease: 'expo.out',
        // De derecha a izquierda, como un contador mecánico
        delay: (strips.length - 1 - i) * 0.04,
        overwrite: true,
      });
    });
  };

  render();
  const mo = new MutationObserver(render);
  mo.observe(source, { childList: true, characterData: true, subtree: true });
  addCleanup(() => {
    mo.disconnect();
    view.remove();
    source.classList.remove('odo-source');
  });
}
