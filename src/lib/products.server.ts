/**
 * Acceso a datos de productos para el render SSR.
 *
 * Vive separado de `products.ts` porque este módulo importa el cliente de BD:
 * el catálogo importa los helpers de presentación también desde el navegador y
 * arrastrar el driver de Turso al bundle del cliente sería un error grave.
 */

import { SEARCH_MIN_CHARS } from './products.ts';
import { reviewAggregateSql } from '../../server/utils/reviews.js';

export { reviewAggregateSql };

// Columnas de ficha técnica que agrega la migración add_ingreso_productos.js
// (app de ingreso). Las páginas públicas las leen solo si existen: si la
// migración no hubiera corrido, la tienda y las fichas siguen como antes en
// vez de fallar. Se confirma una vez por instancia.
let fichaTecnicaLista = false;

export async function tieneFichaTecnica(): Promise<boolean> {
  if (fichaTecnicaLista) return true;
  try {
    const { query } = await import('../../server/db.js');
    const { rows } = await query(
      "SELECT COUNT(*) AS n FROM pragma_table_info('products') WHERE name IN ('variety', 'sca_score', 'description_en')"
    );
    fichaTecnicaLista = Number(rows[0]?.n) === 3;
  } catch {
    /* Sin BD: la consulta de la página falla igual y usa su respaldo. */
  }
  return fichaTecnicaLista;
}

/**
 * Fragmentos SQL (alias `p` = products) para puntaje SCA, variedad y
 * descripción en inglés: los del lote si hay; si no, los de la ficha técnica
 * del producto, cuando sus columnas existen.
 */
export function sqlFichaTecnica(conFicha: boolean) {
  const puntajeLote = '(SELECT MAX(l.score) FROM lots l WHERE l.product_id = p.id AND l.score IS NOT NULL)';
  const variedadLote =
    '(SELECT l.variety FROM lots l WHERE l.product_id = p.id AND l.variety IS NOT NULL ORDER BY l.created_at DESC LIMIT 1)';
  return {
    puntaje: conFicha ? `COALESCE(${puntajeLote}, p.sca_score)` : puntajeLote,
    variedad: conFicha ? `COALESCE(${variedadLote}, p.variety)` : variedadLote,
    descripcionEn: conFicha ? 'p.description_en' : 'NULL',
  };
}

/**
 * Busca productos activos por nombre, origen, proceso, tueste, notas de cata o
 * descripción. Alimenta el render SSR de /buscar y /search; el buscador del
 * header consume el equivalente en `GET /api/products/search`.
 *
 * Devuelve [] si la BD no está disponible: la página muestra su estado vacío en
 * lugar de fallar.
 */
export async function searchProducts(q: string, limit = 24): Promise<any[]> {
  const term = String(q ?? '').trim();
  if (term.length < SEARCH_MIN_CHARS) return [];

  const contains = `%${term}%`;
  const startsWith = `${term}%`;

  try {
    const { query } = await import('../../server/db.js');
    const result = await query(
      `SELECT
         p.id, p.slug, p.name, p.name_en, p.category, p.subcategory,
         p.origin, p.process, p.roast, p.tasting_notes,
         p.price, p.price_usd, p.rating,
         p.weight, p.weight_unit,
         p.image_url      AS image,
         p.stock_quantity AS stock,
         ${reviewAggregateSql('p')}
       FROM products p
       WHERE p.is_active = 1
         AND (p.name LIKE ? OR p.name_en LIKE ? OR p.origin LIKE ?
              OR p.process LIKE ? OR p.roast LIKE ? OR p.subcategory LIKE ?
              OR p.tasting_notes LIKE ? OR p.description LIKE ?)
       ORDER BY
         CASE
           WHEN p.name LIKE ? OR p.name_en LIKE ? THEN 0
           WHEN p.origin LIKE ? THEN 1
           ELSE 2
         END,
         p.is_bestseller DESC, p.rating DESC
       LIMIT ?`,
      [
        contains, contains, contains, contains,
        contains, contains, contains, contains,
        startsWith, startsWith, startsWith,
        limit,
      ]
    );
    return result.rows;
  } catch (_) {
    return [];
  }
}
