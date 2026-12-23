/**
 * Motion del catálogo de la tienda (ES y EN).
 *
 * - Entrada escalonada de las cards visibles al llegar a la rejilla.
 * - Reacomodo con Flip al filtrar u ordenar: las que siguen se deslizan a su
 *   nuevo lugar, las que salen se encogen y las que entran crecen. El script
 *   del catálogo avisa con `shop:beforerender` (foto del estado) y
 *   `shop:render` (animar); con `detail.instant` no se anima.
 * - Luz que sigue al cursor y la foto de cada card que se inclina hacia él.
 *
 * Solo anima: sin esta pieza (movimiento reducido) el catálogo filtra igual.
 */
import { Flip } from 'gsap/Flip';
import { gsap, cursorLight, gridEntrance, type Piece } from '../motion/core.ts';

gsap.registerPlugin(Flip);

export const catalog: Piece = (addCleanup) => {
  const grid = document.getElementById('shopResults');
  if (!grid) return;

  const visibleCards = () => Array.from(grid.children).filter((el) => !(el as HTMLElement).hidden);
  gridEntrance(grid, visibleCards());
  cursorLight(grid, '.pcard', addCleanup);

  let snapshot: Flip.FlipState | null = null;
  let running: gsap.core.Timeline | null = null;

  const onBefore = () => {
    running?.progress(1);
    snapshot = Flip.getState(grid.children);
  };
  const onRender = (e: Event) => {
    const instant = (e as CustomEvent<{ instant?: boolean }>).detail?.instant;
    if (instant || !snapshot) {
      snapshot = null;
      return;
    }
    running = Flip.from(snapshot, {
      duration: 0.6,
      ease: 'power3.inOut',
      absolute: true,
      scale: true,
      nested: false,
      prune: true,
      onEnter: (els) =>
        gsap.fromTo(els, { opacity: 0, scale: 0.9, y: 14 }, { opacity: 1, scale: 1, y: 0, duration: 0.5, ease: 'power3.out', delay: 0.12, stagger: 0.04 }),
      onLeave: (els) => gsap.to(els, { opacity: 0, scale: 0.9, duration: 0.3, ease: 'power2.in' }),
      onComplete: () => {
        // Devuelve el control al CSS de hover (el transform de GSAP lo pisaría)
        gsap.set(grid.children, { clearProps: 'transform,opacity,translate,scale' });
      },
    });
    snapshot = null;
  };
  grid.addEventListener('shop:beforerender', onBefore);
  grid.addEventListener('shop:render', onRender);
  addCleanup(() => {
    grid.removeEventListener('shop:beforerender', onBefore);
    grid.removeEventListener('shop:render', onRender);
    running?.kill();
  });

  // La foto se inclina hacia el cursor (solo con mouse). Un cuadro por evento
  // y solo se escribe la card bajo el puntero.
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let raf = 0;
  let current: HTMLElement | null = null;
  const reset = (media: HTMLElement | null) => {
    media?.style.removeProperty('--mx');
    media?.style.removeProperty('--my');
  };
  const move = (e: PointerEvent) => {
    const media = (e.target as HTMLElement).closest<HTMLElement>('.pcard__media');
    if (media !== current) {
      reset(current);
      current = media;
    }
    if (!media) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const r = media.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / r.width) * 2 - 1;
      const my = ((e.clientY - r.top) / r.height) * 2 - 1;
      media.style.setProperty('--mx', mx.toFixed(3));
      media.style.setProperty('--my', my.toFixed(3));
    });
  };
  const leave = () => {
    cancelAnimationFrame(raf);
    reset(current);
    current = null;
  };
  grid.addEventListener('pointermove', move);
  grid.addEventListener('pointerleave', leave);
  addCleanup(() => {
    cancelAnimationFrame(raf);
    grid.removeEventListener('pointermove', move);
    grid.removeEventListener('pointerleave', leave);
    leave();
  });
};
