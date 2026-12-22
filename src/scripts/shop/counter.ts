/**
 * Mostrador de la tienda (src/components/shop/ShopHero.astro).
 *
 * - Entrada: el titular por palabras, la luz de la ventana que aparece, las
 *   bolsas que se asientan en la repisa y las cenefas que caen del canto.
 * - Con puntero fino: la bolsa se levanta y un brillo recorre el empaque; la
 *   luz se corre un poco con el puntero (paralaje de la pared).
 * - Mientras el mostrador está en pantalla: la rama y el polvo (CSS, con la
 *   clase .is-live) y, cada tanto, un brillo que recorre una bolsa. En táctil
 *   es la única señal de que las bolsas son de verdad.
 *
 * Los enlaces a las fichas no dependen de nada de esto.
 */
import { gsap, SplitText, loopWhileVisible, whileVisible, type Piece } from '../motion/core.ts';

export const counter: Piece = (addCleanup) => {
  const root = document.querySelector<HTMLElement>('[data-shop-hero]');
  if (!root) return;
  const shelf = root.querySelector<HTMLElement>('[data-shelf]');
  const bags = Array.from(root.querySelectorAll<HTMLElement>('.bag'));
  const arts = bags.map((b) => b.querySelector<SVGSVGElement>('.bag__art')!);
  const floors = bags.map((b) => b.querySelector<HTMLElement>('.bag__floor')!);
  const sheens = bags.map((b) => b.querySelector<SVGElement>('.bag__sheen'));

  // ── Entrada ──────────────────────────────────────────────────────────────
  const tl = gsap.timeline({ defaults: { ease: 'power3.out' } });
  const title = root.querySelector<HTMLElement>('[data-split]');
  if (title) {
    const split = SplitText.create(title, { type: 'words', mask: 'words' });
    tl.from(split.words, { yPercent: 110, duration: 1, stagger: 0.05 }, 0);
  }
  tl.from(root.querySelectorAll('.shop-hero__eyebrow, .shop-hero__lead'), { y: 14, opacity: 0, duration: 0.7, stagger: 0.1 }, 0.25);

  if (!shelf || !bags.length) return;
  const sun = shelf.querySelector<HTMLElement>('[data-sun]');

  if (sun) tl.from(sun, { opacity: 0, xPercent: -8, duration: 1.8, ease: 'power2.out' }, 0.1);
  tl.from(arts, { y: 28, opacity: 0, duration: 1.1, ease: 'expo.out', stagger: 0.12, clearProps: 'transform,opacity' }, 0.3)
    .from(floors, { opacity: 0, scaleX: 0.5, duration: 0.9, stagger: 0.12, clearProps: 'transform,opacity' }, 0.4)
    .from(
      root.querySelectorAll('.bag__tag'),
      { rotationX: -80, opacity: 0, transformOrigin: '50% 0%', duration: 0.9, ease: 'back.out(1.7)', stagger: 0.12, clearProps: 'transform,opacity' },
      0.75
    )
    .from(shelf.querySelectorAll('.shelf__bean'), { opacity: 0, duration: 0.6, stagger: 0.05 }, 0.9);

  // ── Brillo que recorre el empaque ────────────────────────────────────────
  const sweep = (i: number) => {
    const sheen = sheens[i];
    if (!sheen) return;
    gsap.fromTo(
      sheen,
      { x: 0, opacity: 1 },
      { x: 300, duration: 1.15, ease: 'power2.inOut', overwrite: true, onComplete: () => gsap.set(sheen, { opacity: 0 }) }
    );
  };

  // ── Bolsa que se levanta (puntero fino) ──────────────────────────────────
  const fine = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
  if (fine) {
    bags.forEach((bag, i) => {
      const enter = () => {
        gsap.to(arts[i], { y: -10, duration: 0.5, ease: 'back.out(2)', overwrite: 'auto' });
        gsap.to(floors[i], { scaleX: 0.78, opacity: 0.55, duration: 0.5, ease: 'power3.out', overwrite: 'auto' });
        sweep(i);
      };
      const leave = () => {
        gsap.to(arts[i], { y: 0, duration: 0.5, ease: 'power3.out', overwrite: 'auto' });
        gsap.to(floors[i], { scaleX: 1, opacity: 1, duration: 0.5, ease: 'power3.out', overwrite: 'auto' });
      };
      bag.addEventListener('pointerenter', enter);
      bag.addEventListener('pointerleave', leave);
      bag.addEventListener('focus', enter);
      bag.addEventListener('blur', leave);
      addCleanup(() => {
        bag.removeEventListener('pointerenter', enter);
        bag.removeEventListener('pointerleave', leave);
        bag.removeEventListener('focus', enter);
        bag.removeEventListener('blur', leave);
      });
    });

    // La luz se corre poco (como si uno cambiara de lugar frente a la pared)
    if (sun) {
      const sx = gsap.quickTo(sun, 'x', { duration: 1.2, ease: 'power3.out' });
      const sy = gsap.quickTo(sun, 'y', { duration: 1.2, ease: 'power3.out' });
      const move = (e: PointerEvent) => {
        const r = shelf.getBoundingClientRect();
        sx(((e.clientX - r.left) / r.width - 0.5) * -18);
        sy(((e.clientY - r.top) / r.height - 0.5) * -8);
      };
      const reset = () => {
        sx(0);
        sy(0);
      };
      shelf.addEventListener('pointermove', move);
      shelf.addEventListener('pointerleave', reset);
      addCleanup(() => {
        shelf.removeEventListener('pointermove', move);
        shelf.removeEventListener('pointerleave', reset);
      });
    }
  }

  // ── Ambiente mientras se ve ──────────────────────────────────────────────
  whileVisible(
    shelf,
    () => shelf.classList.add('is-live'),
    () => shelf.classList.remove('is-live'),
    addCleanup
  );
  addCleanup(() => shelf.classList.remove('is-live'));

  // Un brillo cada 4,5 s, bolsa por bolsa, después de la entrada
  const GAP = 4.5;
  const turns = gsap.timeline({ repeat: -1, delay: 2.4 });
  bags.forEach((_, i) => turns.call(() => sweep(i), undefined, i * GAP));
  turns.to({}, { duration: GAP }, (bags.length - 1) * GAP);
  loopWhileVisible(shelf, turns, addCleanup);
};
