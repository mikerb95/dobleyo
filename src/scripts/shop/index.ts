/**
 * Motion de las páginas de compra: tienda (ES y EN), suscripción y regalos.
 * Cada pieza busca su propio marcado y no hace nada si no está en la página.
 */
import '../../styles/motion.css';
import { registerPiece, start } from '../motion/core.ts';
import { counter } from './counter.ts';
import { catalog } from './catalog.ts';
import { subscription } from './subscription.ts';
import { gifts } from './gifts.ts';
import { guides } from './guides.ts';
import { sections } from './sections.ts';
import { partners } from './partners.ts';
import { affiliates } from './affiliates.ts';
import { accessories } from './accessories.ts';
import { product } from './product.ts';

// Con selector: la pieza vive entera en ese elemento y, si queda por debajo
// de la primera pantalla, se arma después (ver `later` en core.ts). Las que
// tocan varias zonas (sections, gifts, accessories) difieren sus partes por dentro.
registerPiece(counter);
registerPiece(catalog, '#shopResults');
registerPiece(subscription);
registerPiece(gifts);
registerPiece(guides, '[data-brew]');
registerPiece(sections);
registerPiece(partners, '[data-sline]');
registerPiece(affiliates, '[data-rflow]');
registerPiece(accessories);
registerPiece(product);
start();
