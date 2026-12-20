/**
 * Rejillas de la portada (cafés, cacao, kits, blog, reseñas): entrada
 * escalonada al entrar en pantalla y, en las de producto, luz que sigue al
 * cursor. El botón "+" de cada producto de cacao es magnético.
 */
import { gridEntrance, cursorLight, magnetic, type Piece } from '../motion/core.ts';

const GRIDS = ['.shop__grid', '.cshelf__track', '.kits-grid', '.blog-home-grid', '.reviews-home-grid'];
const LIT = [
  ['.shop__grid', '.pc'],
  ['.kits-grid', '.kit-card'],
];

export const grids: Piece = (addCleanup) => {
  for (const sel of GRIDS) {
    const grid = document.querySelector(sel);
    if (grid) gridEntrance(grid);
  }
  for (const [gridSel, cardSel] of LIT) {
    const grid = document.querySelector<HTMLElement>(gridSel);
    if (grid) cursorLight(grid, cardSel, addCleanup);
  }
  document.querySelectorAll<HTMLElement>('.cc__add:not(:disabled)').forEach((btn) => magnetic(btn, addCleanup, 0.4));
};
