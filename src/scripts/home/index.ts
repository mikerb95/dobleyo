/**
 * Motion de la portada (ES y EN comparten este módulo y los mismos componentes).
 * Cada pieza busca su propio marcado y no hace nada si no está en la página.
 */
import '../../styles/motion.css';
import { registerPiece, start } from '../motion/core.ts';
import { hero } from './hero.ts';
import { strip } from './strip.ts';
import { journey } from './journey.ts';
import { manifesto } from './manifesto.ts';
import { farms } from './farms.ts';
import { why } from './why.ts';
import { grids } from './grids.ts';

// Con selector: la pieza vive entera en esa sección y, si queda por debajo
// de la primera pantalla, se arma después (ver `later` en core.ts).
registerPiece(hero);
registerPiece(strip, '[data-origin-strip]');
registerPiece(journey, '[data-journey]');
registerPiece(manifesto, '[data-manifesto]');
registerPiece(farms, '[data-farms]');
registerPiece(why, '[data-why]');
registerPiece(grids);
start();
