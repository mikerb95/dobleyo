/**
 * Rejillas de la portada (cafés, cacao, kits, blog, reseñas): entrada
 * escalonada al entrar en pantalla y, en las de producto, luz que sigue al
 * cursor. El botón "+" de cada producto de cacao es magnético.
 */
import { gridEntrance, cursorLight, magnetic, later, type Piece } from '../motion/core.ts';

const GRIDS = ['.shop__grid', '.cshelf__track', '.kits-grid', '.blog-home-grid', '.reviews-home-grid'];
const LIT: Record<string, string> = {
  '.shop__grid': '.pc',
  '.kits-grid': '.kit-card',
};

export const grids: Piece = (addCleanup) => {
  // Cada rejilla se arma por su cuenta: casi todas viven bajo la primera
  // pantalla y no tienen por qué retrasar la entrada de la página.
  for (const sel of GRIDS) {
    const grid = document.querySelector<HTMLElement>(sel);
    if (!grid) continue;
    later(grid, () => {
      gridEntrance(grid);
      const card = LIT[sel];
      if (card) cursorLight(grid, card, addCleanup);
      grid.querySelectorAll<HTMLElement>('.cc__add:not(:disabled)').forEach((btn) => magnetic(btn, addCleanup, 0.4));
    });
  }
};
