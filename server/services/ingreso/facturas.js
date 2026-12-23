// Facturas de proveedor en la app de ingreso. Sin IA: todo esto es determinista.
//
// - Productos para emparejar cada línea: el que esa línea sumó la última vez
//   con el mismo proveedor (lo más seguro) y los parecidos por nombre.
// - Proveedor: se busca por NIT en `product_suppliers` y, si no está, se crea.
// - Una factura del mismo proveedor y número (o con el mismo CUFE) no se
//   registra dos veces: sumaría dos veces al inventario.
// - Guardar es UNA transacción: la factura de compra en Finanzas (confirmada,
//   por pagar), sus líneas, la entrada al inventario de cada producto con su
//   costo sin IVA y el último precio del proveedor. Si algo falla, no queda nada.

import { query, withTransaction } from '../../db.js';
import { logAudit } from '../audit.js';
import { scheduleStockSync } from '../mlStock.js';
import { ErrorIngreso } from './lector.js';
import { slugDe } from './normalizar.js';
import { nitDe, nitTexto } from './normalizarFactura.js';
import { parecidos } from './productos.js';

const marcas = (n) => Array.from({ length: n }, () => '?').join(', ');
const claveNumero = (numero) => String(numero ?? '').replace(/\s+/g, '').toUpperCase();
const FUENTE = { xml: 'factura electrónica', imagen: 'foto leída con IA', pdf: 'PDF leído con IA', mano: 'datos escritos a mano' };

/** Todos los productos que una línea de factura puede sumar, con su stock y presentaciones. */
export async function productosParaFactura(q = query) {
  const { rows } = await q(
    `SELECT p.id, p.name, p.category, p.origin, p.variety, p.farm, p.brand, p.stock_quantity, p.is_active, p.cost,
            (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS presentaciones
       FROM products p ORDER BY p.name COLLATE NOCASE LIMIT 1000`,
  );
  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    category: p.category,
    origin: p.origin ?? null,
    variety: p.variety ?? null,
    farm: p.farm ?? null,
    brand: p.brand ?? null,
    stock: Number(p.stock_quantity) || 0,
    presentaciones: Number(p.presentaciones) || 0,
    isActive: Number(p.is_active) === 1,
    cost: p.cost == null ? null : Number(p.cost),
  }));
}

/** Proveedor con ese NIT (sin dígito de verificación), o null. */
async function proveedorPorNit(nit, q = query) {
  if (!nit) return null;
  const { rows } = await q('SELECT id, name, tax_id FROM product_suppliers WHERE tax_id IS NOT NULL');
  return rows.find((r) => nitDe(r.tax_id).nit === nit) ?? null;
}

/** La factura ya registrada (mismo proveedor y número, o mismo CUFE): { numero, fecha }, o null. */
async function registrada({ proveedorId, numero, cufe }, q = query) {
  const { rows } = await q(
    `SELECT invoice_number, invoice_date FROM purchase_invoices
      WHERE state != 'cancelada'
        AND ((supplier_id = ? AND REPLACE(UPPER(supplier_invoice_number), ' ', '') = ?)
             OR (? IS NOT NULL AND instr(COALESCE(notes, ''), ?) > 0))
      ORDER BY id DESC LIMIT 1`,
    [proveedorId ?? -1, claveNumero(numero), cufe ?? null, cufe ? `CUFE: ${cufe}` : '-'],
  );
  return rows.length ? { numero: rows[0].invoice_number, fecha: rows[0].invoice_date } : null;
}

/** Para avisar al leer: la factura ya está en Finanzas. */
export async function yaRegistrada({ nit, numero, cufe }) {
  const proveedor = await proveedorPorNit(nitDe(nit).nit);
  if (!proveedor && !cufe) return null;
  return registrada({ proveedorId: proveedor?.id ?? null, numero, cufe });
}

/**
 * Sugerencias de producto por línea: { productos, porLinea: { [id]: { anterior, candidatos } } }.
 * `anterior`: el producto que esa misma línea sumó la última vez con este proveedor.
 */
export async function sugerencias(lineas, nit) {
  const productos = await productosParaFactura();
  const existe = new Set(productos.map((p) => p.id));

  const antes = new Map();
  const proveedor = await proveedorPorNit(nitDe(nit).nit);
  if (proveedor) {
    const { rows } = await query(
      `SELECT pil.description, pil.product_id
         FROM purchase_invoice_lines pil
         JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
        WHERE pi.supplier_id = ? AND pil.product_id IS NOT NULL AND pi.state != 'cancelada'
        ORDER BY pil.id DESC LIMIT 500`,
      [proveedor.id],
    );
    for (const r of rows) {
      const clave = slugDe(r.description);
      if (clave && !antes.has(clave) && existe.has(r.product_id)) antes.set(clave, r.product_id);
    }
  }

  const porLinea = {};
  for (const l of lineas) {
    const anterior = antes.get(slugDe(l.descripcion)) ?? null;
    const parecidosA = parecidos(productos, { name: [l.descripcion, l.codigo].filter(Boolean).join(' ') }, 3).map((p) => p.id);
    porLinea[l.id] = { anterior, candidatos: [...new Set([anterior, ...parecidosA].filter(Boolean))].slice(0, 3) };
  }
  return { productos, porLinea, proveedor: proveedor ? { id: proveedor.id, nombre: proveedor.name } : null };
}

/** Siguiente número interno libre de factura de compra (FC-00001), dentro de la transacción. */
async function numeroInterno(tx) {
  const { rows } = await tx.query('SELECT COUNT(*) AS n FROM purchase_invoices');
  for (let n = Number(rows[0].n) + 1; ; n += 1) {
    const numero = `FC-${String(n).padStart(5, '0')}`;
    const { rows: ocupado } = await tx.query('SELECT 1 FROM purchase_invoices WHERE invoice_number = ?', [numero]);
    if (!ocupado.length) return numero;
  }
}

const redondo = (n) => Math.round(n * 100) / 100;

/**
 * Guarda la factura ya validada (validarFactura): Finanzas e inventario en una
 * transacción. Devuelve { id, numero, proveedor, productos, total, lineas }.
 */
export async function guardarFactura(f, usuarioId) {
  const conProducto = f.lineas.filter((l) => l.destino === 'producto');
  const grupos = new Map();
  for (const l of conProducto) {
    const g = grupos.get(l.productId) ?? { unidades: 0, subtotal: 0 };
    g.unidades += l.unidades;
    g.subtotal += l.subtotal;
    grupos.set(l.productId, g);
  }
  const ids = [...grupos.keys()];

  const r = await withTransaction(async (tx) => {
    const porId = new Map();
    if (ids.length) {
      const { rows } = await tx.query(
        `SELECT p.id, p.name, p.stock_quantity,
                (SELECT COUNT(*) FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1) AS presentaciones
           FROM products p WHERE p.id IN (${marcas(ids.length)})`,
        ids,
      );
      for (const p of rows) porId.set(p.id, p);
      for (const id of ids) {
        const p = porId.get(id);
        if (!p) throw new ErrorIngreso(409, 'Uno de los productos elegidos ya no existe. Vuelva a elegirlo en la factura.');
        if (Number(p.presentaciones) > 0) {
          throw new ErrorIngreso(409, `${p.name} se vende por presentaciones: sus unidades se suman a cada presentación en Productos del panel. Marque esa línea como "no es inventario".`);
        }
      }
    }

    let proveedor = await proveedorPorNit(f.nit, tx.query);
    let proveedorNuevo = false;
    if (!proveedor) {
      const { rows } = await tx.query(
        `INSERT INTO product_suppliers (name, tax_id, notes, is_active) VALUES (?, ?, ?, 1) RETURNING id, name`,
        [f.proveedor, nitTexto({ nit: f.nit, dv: f.dv }), 'Creado desde una factura en la app de ingreso.'],
      );
      proveedor = rows[0];
      proveedorNuevo = true;
    }

    const repetida = await registrada({ proveedorId: proveedor.id, numero: f.numero, cufe: f.cufe }, tx.query);
    if (repetida) {
      throw new ErrorIngreso(409, `Esta factura ya está registrada como ${repetida.numero}. No se volvió a sumar al inventario.`);
    }

    const numero = await numeroInterno(tx);
    const notas = `Registrada desde la app de ingreso (${FUENTE[f.fuente] ?? 'app de ingreso'}).${f.cufe ? ` CUFE: ${f.cufe}` : ''}`;
    const { rows: [factura] } = await tx.query(
      `INSERT INTO purchase_invoices
         (invoice_number, supplier_invoice_number, supplier_id, invoice_date, due_date, state, payment_term_days,
          subtotal, tax_amount, total_amount, amount_paid, amount_due, notes, user_id)
       VALUES (?, ?, ?, ?, ?, 'confirmada', ?, ?, ?, ?, 0, ?, ?, ?) RETURNING id`,
      [numero, f.numero, proveedor.id, f.fecha, f.vencimiento, f.plazo, f.subtotal, f.iva, f.total, f.total, notas, usuarioId || null],
    );

    for (const l of f.lineas) {
      await tx.query(
        `INSERT INTO purchase_invoice_lines
           (purchase_invoice_id, product_id, description, quantity, unit_price, tax_rate, subtotal, total)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [factura.id, l.destino === 'producto' ? l.productId : null, l.descripcion, l.cantidad,
          redondo(l.subtotal / l.cantidad), l.ivaPorcentaje, l.subtotal, redondo(l.subtotal + l.iva)],
      );
    }

    const productos = [];
    for (const [id, g] of grupos) {
      const costo = Math.round(g.subtotal / g.unidades);
      const antes = Number(porId.get(id).stock_quantity) || 0;
      // Suma atómica: no pisa una venta que entre al mismo tiempo.
      await tx.query(
        `UPDATE products SET stock_quantity = stock_quantity + ?, cost = ?, updated_at = datetime('now') WHERE id = ?`,
        [g.unidades, costo, id],
      );
      await tx.query(
        `INSERT INTO inventory_movements (product_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, notes, user_id)
         VALUES (?, 'entrada', ?, ?, ?, ?, ?, ?, ?)`,
        [id, g.unidades, antes, antes + g.unidades, `Factura de proveedor ${f.numero}`, numero, proveedor.name, usuarioId || null],
      );
      const { rows: precio } = await tx.query(
        'SELECT id FROM product_supplier_prices WHERE product_id = ? AND supplier_id = ? ORDER BY id DESC LIMIT 1',
        [id, proveedor.id],
      );
      if (precio.length) {
        await tx.query(
          `UPDATE product_supplier_prices SET cost_price = ?, last_order_date = ?, updated_at = datetime('now') WHERE id = ?`,
          [costo, f.fecha, precio[0].id],
        );
      } else {
        await tx.query(
          'INSERT INTO product_supplier_prices (product_id, supplier_id, cost_price, last_order_date) VALUES (?, ?, ?, ?)',
          [id, proveedor.id, costo, f.fecha],
        );
      }
      productos.push({ id, name: porId.get(id).name, unidades: g.unidades, antes, despues: antes + g.unidades, costo });
    }

    return {
      id: factura.id,
      numero,
      numeroProveedor: f.numero,
      proveedor: { id: proveedor.id, nombre: proveedor.name, nuevo: proveedorNuevo },
      productos,
      lineas: f.lineas.length,
      total: f.total,
      vencimiento: f.vencimiento,
    };
  });

  await logAudit(usuarioId, 'create', 'purchase_invoice', r.id, {
    via: 'app_ingreso',
    invoice_number: r.numero,
    supplier_invoice_number: f.numero,
    supplier_id: r.proveedor.id,
    total_amount: f.total,
    fuente: f.fuente,
    productos: r.productos.map((p) => ({ id: p.id, unidades: p.unidades, costo: p.costo })),
  });
  // Lo que esté publicado en MercadoLibre se actualiza allá también.
  if (ids.length) scheduleStockSync(ids);
  return r;
}
