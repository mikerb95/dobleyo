/**
 * Sombra de la rama de cafeto que cae dentro de la luz de la ventana en el
 * mostrador de la tienda (src/components/shop/ShopHero.astro).
 *
 * Sale de la misma geometría del grabado del sitio (src/lib/engraving.ts):
 * se pinta la silueta en negro, se difumina aquí y se guarda como máscara
 * (solo importa el alfa). Difuminarla en el navegador con un filtro costaba
 * pintado en cada cuadro mientras la rama se mece; así es una imagen fija.
 *
 * Uso: node scripts/build-shelf-shadow.mjs
 */
import sharp from 'sharp';
import { compactBranch } from '../src/lib/engraving.ts';

const W = 600;
const H = 900;
const OUT_W = 420;
const pieces = compactBranch({ seed: 23, width: W, height: H, nodes: 3, from: 'top-left' });
// Cada subtrazo va en su propio <path>: unidos, los que giran al revés se
// restan (regla nonzero) y las cerezas quedaban con huecos.
const fills = pieces
  .map((p) => p.fill)
  .filter(Boolean)
  .join('')
  .split(/(?=M)/)
  .map((d) => `<path d="${d}"/>`)
  .join('');
const lines = pieces.map((p) => p.line).filter(Boolean).join('');

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <g fill="black">${fills}</g>
  <path d="${lines}" fill="none" stroke="black" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

await sharp(Buffer.from(svg))
  .resize({ width: OUT_W })
  .blur(4.5)
  .webp({ quality: 70, alphaQuality: 70 })
  .toFile('public/assets/img/tienda/sombra-rama.webp');

console.log('public/assets/img/tienda/sombra-rama.webp listo');
