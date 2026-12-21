// Guardado de la app de ingreso: buscar parecidos, crear el producto y sumar
// stock a uno que ya existe. Sin IA: todo esto es determinista.

import { query, withTransaction } from '../../db.js';
import { logAudit } from '../audit.js';
import { scheduleStockSync } from '../mlStock.js';
import { slugDe } from './normalizar.js';

const VACIAS = new Set([
  'cafe', 'coffee', 'de', 'del', 'la', 'el', 'los', 'las', 'y', 'en', 'con', 'para',
  'grano', 'molido', 'tostado', 'kg', 'gr', 'ml',
]);

/** Palabras con significado de un texto, sin acentos ni palabras vacías. */
export function palabrasDe(texto) {
  return [...new Set(
    (slugDe(texto) ?? '').split('-').filter((p) => p.length >= 3 && !VACIAS.has(p) && !/^\d+g?$/.test(p)),
  )];
}

/**
 * Ordena candidatos por parecido con el borrador (palabras en común en nombre,
 * origen, variedad y marca). Pura: recibe filas, devuelve las que se parecen.
 */
export function parecidos(candidatos, borrador, max = 4) {
  const buscadas = palabrasDe(
    [borrador.name, borrador.municipality, borrador.department, borrador.variety, borrador.farm, borrador.brand, borrador.model]
      .filter(Boolean)
      .join(' '),
  );
  if (!buscadas.length) return [];
  return candidatos
    .map((c) => {
      const propias = new Set(palabrasDe([c.name, c.origin, c.variety, c.farm, c.brand].filter(Boolean).join(' ')));
      const comunes = buscadas.filter((p) => propias.has(p));
      return { ...c, coincidencias: comunes.length };
    })
    .filter((c) => c.coincidencias >= Math.min(2, buscadas.length))
    .sort((a, b) => b.coincidencias - a.coincidencias)
    .slice(0, max);
}

/** Cuántas presentaciones activas (250 g, 500 g, molido...) tiene cada producto. */
async function presentacionesDe(ids) {
  if (!ids.length) return new Map();
  const { rows } = await query(
    `SELECT product_id, COUNT(*) AS n FROM product_variants
      WHERE is_active = 1 AND product_id IN (${ids.map(() => '?').join(', ')})
      GROUP BY product_id`,
    ids,
  );
  return new Map(rows.map((r) => [r.product_id, Number(r.n)]));
}

export async function buscarParecidos(borrador) {
  const category = borrador.category === 'accesorio' ? 'accesorio' : 'cafe';
  const { rows } = await query(
    `SELECT id, name, origin, variety, farm, brand, price, stock_quantity, is_active, image_url, weight
       FROM products WHERE category = ? ORDER BY updated_at DESC, created_at DESC LIMIT 500`,
    [category],
  );
  const lista = parecidos(rows, borrador);
  const presentaciones = await presentacionesDe(lista.map((p) => p.id));
  return lista.map((p) => ({
    id: p.id,
    name: p.name,
    origin: p.origin ?? null,
    variety: p.variety ?? null,
    brand: p.brand ?? null,
    price: Number(p.price) || 0,
    // Unidades físicas, las mismas que muestra "el stock pasó de X a Y".
    stock: Number(p.stock_quantity) || 0,
    // Con presentaciones activas la tienda vende por presentación: las
    // unidades no se suman al producto sino a cada presentación (panel).
    presentaciones: presentaciones.get(p.id) ?? 0,
    isActive: Number(p.is_active) === 1,
    imageUrl: p.image_url ?? null,
    weight: p.weight == null ? null : Number(p.weight),
  }));
}

async function libre(campo, base) {
  for (let i = 1; i < 100; i += 1) {
    const valor = i === 1 ? base : `${base}-${i}`;
    const { rows } = await query(`SELECT 1 FROM products WHERE ${campo} = ?`, [valor]);
    if (!rows.length) return valor;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Crea el producto (ya validado) y su movimiento de entrada, en una transacción. */
export async function crearProducto(p, usuarioId) {
  const prefijo = p.category === 'accesorio' ? 'acc' : 'cf';
  const base = slugDe(p.name) ?? Date.now().toString(36);
  const id = await libre('id', `${prefijo}-${base}`);
  const slug = await libre('slug', base);

  await withTransaction(async (tx) => {
    await tx.query(
      `INSERT INTO products (
         id, slug, name, name_en, description, description_en, category, subcategory,
         origin, process, roast, variety, altitude_min, altitude_max, producer, farm, sca_score,
         tasting_notes, brand, dimensions, price, cost, stock_quantity, stock_min,
         weight, weight_unit, image_url, is_active, is_new, meta_description, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'g', ?, ?, 1, ?, datetime('now'))`,
      [
        id, slug, p.name, p.name_en, p.description, p.description_en, p.category, p.subcategory,
        p.origin, p.process, p.roast, p.variety, p.altitude_min, p.altitude_max, p.producer, p.farm, p.sca_score,
        p.tasting_notes, p.brand, p.dimensions, p.price, p.cost, p.stock_quantity, p.stock_min,
        p.weight, p.image_url, p.is_active, p.meta_description,
      ],
    );
    if (p.stock_quantity > 0) {
      await tx.query(
        `INSERT INTO inventory_movements (product_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, user_id)
         VALUES (?, 'entrada', ?, 0, ?, 'Ingreso inicial (app de ingreso)', 'INGRESO', ?)`,
        [id, p.stock_quantity, p.stock_quantity, usuarioId],
      );
    }
  });

  await logAudit(usuarioId, 'create', 'product', id, {
    via: 'app_ingreso', name: p.name, category: p.category, price: p.price, stock_quantity: p.stock_quantity,
  });
  return { id, slug };
}

/**
 * Suma unidades a un producto existente. El UPDATE es atómico (stock + n) para
 * no pisar una venta que entre al mismo tiempo; el costo solo cambia si viene.
 *
 * Un producto con presentaciones activas vende por presentación (su
 * disponible es la suma de ellas, ver routes/stock.js): sumarle al producto no
 * pondría nada a la venta. Devuelve { conPresentaciones: true } sin escribir.
 */
export async function sumarStock({ productId, cantidad, costo }, usuarioId) {
  const resultado = await withTransaction(async (tx) => {
    const { rows } = await tx.query(
      `SELECT p.id, p.name, p.stock_quantity,
              (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS presentaciones
         FROM products p WHERE p.id = ?`,
      [productId],
    );
    if (!rows.length) return null;
    if (Number(rows[0].presentaciones) > 0) return { conPresentaciones: true, id: productId, name: rows[0].name };
    const antes = Number(rows[0].stock_quantity) || 0;
    await tx.query(
      `UPDATE products SET stock_quantity = stock_quantity + ?, cost = COALESCE(?, cost), updated_at = datetime('now') WHERE id = ?`,
      [cantidad, costo, productId],
    );
    await tx.query(
      `INSERT INTO inventory_movements (product_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, user_id)
       VALUES (?, 'entrada', ?, ?, ?, 'Reabastecimiento (app de ingreso)', 'INGRESO', ?)`,
      [productId, cantidad, antes, antes + cantidad, usuarioId],
    );
    return { id: productId, name: rows[0].name, antes, despues: antes + cantidad };
  });
  if (!resultado || resultado.conPresentaciones) return resultado;

  await logAudit(usuarioId, 'stock_in', 'product', productId, { via: 'app_ingreso', cantidad, costo });
  // Si el producto está publicado en MercadoLibre, se actualiza allá también.
  scheduleStockSync([productId]);
  return resultado;
}
