/**
 * Nivel alto del mega menú: coreografía con GSAP y granos en un canvas.
 * Se descarga aparte (import dinámico): el medio y el básico no lo pagan.
 *
 * El telón:
 * 1. Los granos del header se apartan desde el botón hacia los lados
 *    (física de resorte en src/lib/navBeans.ts).
 * 2. Por ese hueco baja una columna oscura del ancho del botón y luego se
 *    abre a todo el ancho (clip-path, todo en porcentajes).
 * 3. El contenido entra desde el botón hacia afuera.
 * Al cambiar de botón el hueco viaja, la hoja ajusta su alto y el contenido
 * entra desde el lado hacia donde fue el cursor. Al cerrar, la hoja vuelve a
 * la ranura y los granos regresan con un rebote leve.
 *
 * Guardia en vivo: si una apertura pierde demasiados fotogramas, avisa al
 * controlador (ctx.onSlow) y el menú baja al nivel medio.
 */
import { gsap } from 'gsap';
import type { Adapter, AdapterContext } from './menu.ts';
import { sampleFrames } from './menu.ts';
import { slitInsets, insetClip, staggerFrom } from '../../lib/navMenu.ts';
import { layoutBeans, step, approach, type Bean, type Field } from '../../lib/navBeans.ts';
import { shouldDowngrade } from '../../lib/navTier.ts';

const BEAN_SRC = '/assets/branding/coffebeannav.png';

// ─── Granos en canvas ───────────────────────────────────────────────────────

interface BeanLayer {
  canvas: HTMLCanvasElement;
  setGap(center: number | null, half?: number): void;
  /** Dibuja cada fotograma durante `ms` (prueba de fluidez). */
  benchmark(ms: number): Promise<number[]>;
  destroy(): void;
}

/**
 * Lee los granos que pintó el header actual (posición en %, giro, escala y
 * tamaño) para que el cambio de imágenes a canvas no se note. Sin ellos, usa
 * la distribución determinista de navBeans.
 */
function beansFromImgs(imgs: HTMLImageElement[], width: number, height: number, aspect: number): Bean[] {
  return imgs.map((img, i) => {
    const size = parseFloat(img.style.getPropertyValue('--bean-size')) || 24;
    const left = (parseFloat(img.style.left) / 100) * width;
    const top = (parseFloat(img.style.top) / 100) * height;
    return {
      // El centro del <img>, que es donde giraba y escalaba.
      hx: left + size / 2,
      hy: top + (size * aspect) / 2,
      size,
      scale: parseFloat(img.style.getPropertyValue('--s')) || 1,
      rot: ((parseFloat(img.style.getPropertyValue('--rot')) || 0) * Math.PI) / 180,
      rand: ((i * 2654435761) % 1000) / 1000,
      x: 0, y: 0, vx: 0, vy: 0, a: 0, va: 0,
    };
  });
}

async function createBeanLayer(header: HTMLElement): Promise<BeanLayer | null> {
  const host = header.querySelector<HTMLElement>('.container');
  if (!host) return null;
  const img = new Image();
  img.src = BEAN_SRC;
  try {
    await img.decode();
  } catch {
    return null;
  }
  const aspect = img.naturalHeight / img.naturalWidth || 1;

  // Sprite con la sombra y el color de la navbar actual, horneado una vez:
  // así cada fotograma solo copia píxeles (sin filtros por grano).
  // A 4× del tamaño típico: drop-shadow(0 2px 2px) de la navbar = 8 px aquí.
  const SPRITE = 96;
  const pad = 24;
  const sprite = document.createElement('canvas');
  sprite.width = SPRITE + pad * 2;
  sprite.height = Math.round(SPRITE * aspect) + pad * 2;
  const sctx = sprite.getContext('2d')!;
  sctx.filter = 'saturate(110%) brightness(1.05)';
  sctx.shadowColor = 'rgba(0, 0, 0, .22)';
  sctx.shadowBlur = 8;
  sctx.shadowOffsetY = 8;
  sctx.drawImage(img, pad, pad, SPRITE, SPRITE * aspect);

  const canvas = document.createElement('canvas');
  canvas.className = 'mm-beans';
  canvas.setAttribute('aria-hidden', 'true');
  const ctx2d = canvas.getContext('2d');
  if (!ctx2d) return null;
  host.insertBefore(canvas, host.firstChild);

  let width = 0;
  let height = 0;
  let dpr = 1;
  let beans: Bean[] = [];
  const field: Field = { pointer: null, gap: null };
  let gapGoal = 0;
  let gapCenter = 0;
  let gapHalf = 80;

  function measure() {
    const r = canvas.getBoundingClientRect();
    width = r.width;
    height = r.height;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const imgs = [...header.querySelectorAll<HTMLImageElement>('.nav-beans .bean')];
    beans = imgs.length ? beansFromImgs(imgs, width, height, aspect) : layoutBeans(width, height);
    draw();
  }

  function draw() {
    ctx2d!.setTransform(1, 0, 0, 1, 0, 0);
    ctx2d!.clearRect(0, 0, canvas.width, canvas.height);
    for (const b of beans) {
      const cos = Math.cos(b.rot + b.a) * b.scale * dpr;
      const sin = Math.sin(b.rot + b.a) * b.scale * dpr;
      ctx2d!.setTransform(cos, sin, -sin, cos, (b.hx + b.x) * dpr, (b.hy + b.y) * dpr);
      // El sprite trae margen para la sombra: se escala entero y se centra en
      // el grano, no en el margen.
      const k = b.size / SPRITE;
      ctx2d!.drawImage(
        sprite,
        -(SPRITE / 2 + pad) * k,
        -((SPRITE * aspect) / 2 + pad) * k,
        sprite.width * k,
        sprite.height * k
      );
    }
  }

  // Bucle que se duerme: sin movimiento no pide fotogramas.
  let raf = 0;
  let last = 0;
  function frame(t: number) {
    const dt = last ? Math.min(0.05, (t - last) / 1000) : 1 / 60;
    last = t;
    if (field.gap || gapGoal > 0) {
      const open = approach(field.gap?.open ?? 0, gapGoal, dt, 10);
      field.gap = open <= 0 && gapGoal === 0 ? null : { center: gapCenter, half: gapHalf, open };
    }
    const moving = step(beans, field, dt);
    draw();
    const gapSettling = field.gap ? field.gap.open !== gapGoal : false;
    if (moving || gapSettling) raf = requestAnimationFrame(frame);
    else {
      raf = 0;
      last = 0;
    }
  }
  const wake = () => {
    if (!raf && !document.hidden) raf = requestAnimationFrame(frame);
  };

  const ac = new AbortController();
  const opts = { signal: ac.signal, passive: true } as AddEventListenerOptions;
  header.addEventListener('pointermove', (e) => {
    const r = canvas.getBoundingClientRect();
    field.pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
    wake();
  }, opts);
  header.addEventListener('pointerleave', () => {
    field.pointer = null;
    wake();
  }, opts);
  document.addEventListener('visibilitychange', wake, opts);
  const ro = new ResizeObserver(() => measure());
  ro.observe(canvas);

  document.documentElement.classList.add('mm-alto');
  measure();

  return {
    canvas,
    setGap(center, half = 80) {
      if (center === null) {
        gapGoal = 0;
      } else {
        const r = canvas.getBoundingClientRect();
        gapCenter = center - r.left;
        gapHalf = half;
        gapGoal = 1;
        if (!field.gap) field.gap = { center: gapCenter, half, open: 0 };
      }
      wake();
    },
    benchmark(ms) {
      return sampleFrames(ms, () => {
        step(beans, field, 1 / 60);
        draw();
      });
    },
    destroy() {
      ac.abort();
      ro.disconnect();
      cancelAnimationFrame(raf);
      canvas.remove();
      document.documentElement.classList.remove('mm-alto');
    },
  };
}

// ─── Adaptador ──────────────────────────────────────────────────────────────

export async function createAlto(ctx: AdapterContext): Promise<Adapter> {
  const { sheet, backdrop } = ctx;
  const beans = await createBeanLayer(ctx.header);
  let tl: gsap.core.Timeline | null = null;
  let heightTween: gsap.core.Tween | null = null;
  let closing = false;

  // Guardia de fluidez: intervalos del ticker de GSAP durante cada apertura.
  // El oyente solo está puesto mientras se mide: con un oyente fijo, GSAP no
  // duerme su ticker y pediría 60 fotogramas por segundo con el menú quieto.
  let watching = false;
  const deltas: number[] = [];
  const onTick = (_t: number, deltaTime: number) => {
    deltas.push(deltaTime);
  };
  const stopWatching = () => {
    watching = false;
    gsap.ticker.remove(onTick);
  };
  let slowStrikes = 0;
  let watchCall: gsap.core.Tween | null = null;
  let hiddenWhileWatching = false;
  const onVisibility = () => {
    if (watching && document.hidden) hiddenWhileWatching = true;
  };
  document.addEventListener('visibilitychange', onVisibility);
  function watch(seconds: number) {
    // Una medición a la vez: si se reabre antes de terminar, la anterior se
    // descarta (cortada a la mitad parecería un equipo lento).
    watchCall?.kill();
    deltas.length = 0;
    hiddenWhileWatching = document.hidden;
    watching = true;
    gsap.ticker.add(onTick);
    watchCall = gsap.delayedCall(seconds, () => {
      stopWatching();
      watchCall = null;
      // Con la pestaña oculta el navegador no pinta: no dice nada del equipo.
      if (hiddenWhileWatching || document.hidden) return;
      // Dos aperturas seguidas que se arrastran: el equipo no puede con esto.
      // Menos de 12 fotogramas en 0,6 s ya es menos de 20 fps.
      if (deltas.length < 12 || shouldDowngrade(deltas.slice(1))) {
        slowStrikes += 1;
        if (slowStrikes >= 2) ctx.onSlow('La animación perdió fotogramas en este equipo');
      } else {
        slowStrikes = 0;
      }
    });
  }

  const gapFor = (trigger: HTMLElement) => {
    const r = trigger.getBoundingClientRect();
    return { center: r.left + r.width / 2, half: r.width / 2 + 52, rect: r };
  };

  function entrance(panel: HTMLElement, originX: number, baseDelay: number, dx = 0) {
    const vw = window.innerWidth;
    panel.querySelectorAll<HTMLElement>('[data-mm-in]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const delay = baseDelay + staggerFrom(r.left + r.width / 2, originX, vw);
      gsap.fromTo(
        el,
        { y: 16, x: dx, opacity: 0 },
        { y: 0, x: 0, opacity: 1, duration: 0.55, ease: 'power3.out', delay, clearProps: 'transform,opacity' }
      );
    });
    // Regalos: la tapa de la caja se levanta.
    const lid = panel.querySelector('[data-mm-lid]');
    if (lid) {
      gsap.fromTo(
        lid,
        { rotation: 0, y: 0 },
        { rotation: 14, y: -10, duration: 0.7, ease: 'back.out(2.2)', delay: baseDelay + 0.18 }
      );
    }
  }

  function setHeight(panel: HTMLElement, animate: boolean) {
    const h = panel.offsetHeight;
    heightTween?.kill();
    if (animate) heightTween = gsap.to(sheet, { height: h, duration: 0.42, ease: 'power3.inOut' });
    else gsap.set(sheet, { height: h });
  }

  // Inclinación leve de las tarjetas hacia el cursor (máximo 4 grados).
  const ac = new AbortController();
  sheet.addEventListener('pointermove', (e) => {
    const card = (e.target as Element).closest?.('[data-mm-tilt]') as HTMLElement | null;
    if (!card) return;
    const media = card.querySelector<HTMLElement>('.mm-card__media, .mm-tile__media') ?? card;
    const r = card.getBoundingClientRect();
    const px = (e.clientX - r.left) / r.width - 0.5;
    const py = (e.clientY - r.top) / r.height - 0.5;
    gsap.to(media, { rotationY: px * 8, rotationX: -py * 8, duration: 0.5, ease: 'power3.out', transformPerspective: 700 });
  }, { signal: ac.signal, passive: true });
  sheet.addEventListener('pointerout', (e) => {
    const card = (e.target as Element).closest?.('[data-mm-tilt]') as HTMLElement | null;
    if (!card || card.contains(e.relatedTarget as Node)) return;
    const media = card.querySelector<HTMLElement>('.mm-card__media, .mm-tile__media') ?? card;
    gsap.to(media, { rotationY: 0, rotationX: 0, duration: 0.6, ease: 'power3.out' });
  }, { signal: ac.signal, passive: true });

  return {
    open(panel, trigger) {
      // Se mira antes de matar la timeline del cierre.
      const wasClosing = closing;
      closing = false;
      tl?.kill();
      const { center, half, rect } = gapFor(trigger);
      const vw = window.innerWidth;
      const { left, right } = slitInsets(rect.left - 10, rect.right + 10, vw);
      sheet.style.setProperty('--mm-ox', `${(center / vw) * 100}%`);
      setHeight(panel, false);
      beans?.setGap(center, half);

      tl = gsap.timeline();
      if (wasClosing) {
        // Se reabre a mitad del cierre: directo a todo el ancho.
        tl.to(sheet, { clipPath: insetClip(0, 0, 0, 0), duration: 0.4, ease: 'expo.out' });
      } else {
        tl.fromTo(
          sheet,
          { clipPath: insetClip(0, right, 100, left) },
          { clipPath: insetClip(0, right, 0, left), duration: 0.2, ease: 'power2.in' }
        ).to(sheet, { clipPath: insetClip(0, 0, 0, 0), duration: 0.55, ease: 'expo.out' });
      }
      gsap.to(backdrop, { opacity: 1, duration: 0.35, ease: 'power2.out' });
      gsap.set(panel, { opacity: 1, x: 0 });
      entrance(panel, center, wasClosing ? 0.02 : 0.12);
      watch(0.6);
    },

    swap(from, to, trigger, dir) {
      const { center, half } = gapFor(trigger);
      sheet.style.setProperty('--mm-ox', `${(center / window.innerWidth) * 100}%`);
      beans?.setGap(center, half);
      setHeight(to, true);
      gsap.killTweensOf(from);
      gsap.to(from, {
        x: -dir * 40,
        opacity: 0,
        duration: 0.2,
        ease: 'power2.in',
        onComplete: () => {
          from.classList.remove('is-leaving');
          gsap.set(from, { clearProps: 'transform,opacity' });
        },
      });
      gsap.killTweensOf(to);
      // Si vuelve a un panel que aún salía, se borra el corrimiento de esa salida.
      gsap.set(to, { x: 0 });
      gsap.fromTo(to, { opacity: 0 }, { opacity: 1, duration: 0.3, ease: 'power2.out', delay: 0.06 });
      entrance(to, center, 0.08, dir * 28);
    },

    close(panel, trigger, done) {
      tl?.kill();
      closing = true;
      const { rect } = gapFor(trigger);
      const { left, right } = slitInsets(rect.left - 10, rect.right + 10, window.innerWidth);
      beans?.setGap(null);
      gsap.to(backdrop, { opacity: 0, duration: 0.28, ease: 'power2.out' });
      tl = gsap.timeline({
        onComplete: () => {
          closing = false;
          done();
        },
      });
      // La entrada que aún corre (cierre justo después de abrir) no debe volver
      // a mostrar el contenido mientras la hoja se recoge.
      const items = panel.querySelectorAll('[data-mm-in]');
      const lid = panel.querySelector('[data-mm-lid]');
      gsap.killTweensOf(items);
      if (lid) gsap.killTweensOf(lid);
      tl.to(items, { opacity: 0, duration: 0.12, ease: 'power1.in' }, 0)
        .to(sheet, { clipPath: insetClip(0, right, 0, left), duration: 0.24, ease: 'power3.in' }, 0.02)
        .to(sheet, { clipPath: insetClip(0, right, 100, left), duration: 0.14, ease: 'power2.in' })
        .set(items, { clearProps: 'opacity,transform' });
      if (lid) gsap.to(lid, { rotation: 0, y: 0, duration: 0.2 });
    },

    fit(panel) {
      setHeight(panel, true);
    },

    benchmark(ms) {
      return beans ? beans.benchmark(ms) : sampleFrames(ms);
    },

    destroy() {
      tl?.kill();
      heightTween?.kill();
      watchCall?.kill();
      stopWatching();
      ac.abort();
      document.removeEventListener('visibilitychange', onVisibility);
      gsap.killTweensOf([sheet, backdrop]);
      gsap.set([sheet, backdrop], { clearProps: 'all' });
      // El medio anima con CSS: no deben quedar tweens ni estilos en línea
      // (opacidad, giros de las tarjetas, tapa del regalo) de este nivel.
      const all = sheet.querySelectorAll<HTMLElement>('.mm-panel, .mm-panel *');
      gsap.killTweensOf(all);
      gsap.set(all, { clearProps: 'transform,opacity' });
      beans?.destroy();
    },
  };
}
