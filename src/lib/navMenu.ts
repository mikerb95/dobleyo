/**
 * Lógica pura del mega menú (sin DOM, con pruebas): geometría del telón,
 * intención del cursor, ideas de regalo, envío gratis y qué mostrar en
 * "Para usted" según los datos del navegador y de la cuenta.
 */

import { FREE_SHIPPING_COP } from './gifts.ts';

// ─── Geometría del telón ────────────────────────────────────────────────────

/**
 * Recorte del panel como una ranura bajo el botón. Todo en porcentajes: GSAP
 * salta a mitad de camino si se mezclan % y px en `clip-path`.
 */
export function slitInsets(itemLeft: number, itemRight: number, viewportWidth: number) {
  const vw = Math.max(1, viewportWidth);
  const left = Math.min(100, Math.max(0, (itemLeft / vw) * 100));
  const right = Math.min(100, Math.max(0, ((vw - itemRight) / vw) * 100));
  return { left: round2(left), right: round2(right) };
}

export function insetClip(top: number, right: number, bottom: number, left: number): string {
  return `inset(${round2(top)}% ${round2(right)}% ${round2(bottom)}% ${round2(left)}%)`;
}

/** Retraso de entrada de un bloque según su distancia al botón (abre desde ahí). */
export function staggerFrom(elCenterX: number, originX: number, viewportWidth: number, max = 0.22): number {
  const vw = Math.max(1, viewportWidth);
  return round2(Math.min(1, Math.abs(elCenterX - originX) / (vw * 0.6)) * max);
}

// ─── Intención del cursor ───────────────────────────────────────────────────

export interface PointerSample {
  x: number;
  y: number;
  t: number;
}

/** Abrir el primer panel: el cursor debe quedarse un momento sobre el botón. */
export const OPEN_INTENT_MS = 120;
/** Cambiar de panel cuando el cursor va de lado por la fila de botones. */
export const SWITCH_INTENT_MS = 70;
/** Cambiar de panel cuando el cursor baja en diagonal hacia el panel abierto. */
export const AIM_DELAY_MS = 260;
/** Gracia al salir del header y del panel antes de cerrar. */
export const CLOSE_GRACE_MS = 260;

/**
 * Con un panel abierto, cuánto esperar antes de cambiar al botón que el
 * cursor acaba de tocar. Si el cursor baja hacia el panel (va a usarlo y solo
 * roza el botón vecino), se espera más; si va de lado, se cambia casi ya.
 */
export function switchDelay(samples: PointerSample[]): number {
  if (samples.length < 2) return SWITCH_INTENT_MS;
  const a = samples[0];
  const b = samples[samples.length - 1];
  const dt = Math.max(1, b.t - a.t);
  const vx = (b.x - a.x) / dt;
  const vy = (b.y - a.y) / dt;
  const goingDown = vy > 0.12 && vy >= Math.abs(vx) * 0.35;
  return goingDown ? AIM_DELAY_MS : SWITCH_INTENT_MS;
}

// ─── Precios, envío y suscripción ───────────────────────────────────────────

/** Lo que falta para el envío gratis (0 si ya aplica). */
export function freeShippingLeft(subtotalCop: number, threshold = FREE_SHIPPING_COP): number {
  const s = Number(subtotalCop) || 0;
  return Math.max(0, threshold - s);
}

/** Avance hacia el envío gratis, de 0 a 1. */
export function freeShippingProgress(subtotalCop: number, threshold = FREE_SHIPPING_COP): number {
  const s = Number(subtotalCop) || 0;
  return threshold <= 0 ? 1 : Math.min(1, Math.max(0, s / threshold));
}

/** Igual que server/routes/subscriptions.js: round(subtotal × (100 − %) / 100). */
export function subscriberPrice(priceCop: number, discountPercent: number, quantity = 1): number {
  const subtotal = (Number(priceCop) || 0) * Math.max(1, Math.floor(quantity));
  return Math.round((subtotal * (100 - discountPercent)) / 100);
}

// ─── Ideas de regalo ────────────────────────────────────────────────────────

export interface GiftProduct {
  id: string;
  name: string;
  category: string;
  price: number;
  stock?: number | null;
}

export interface GiftIdea {
  kind: 'cafe-cacao' | 'dos-cafes' | 'cacao';
  items: [GiftProduct, GiftProduct];
  total: number;
  freeShipping: boolean;
}

/**
 * Parejas de productos reales para regalar mientras no haya kits activos. Se
 * prefieren las que alcanzan el envío gratis, las que mezclan café y cacao, y
 * los totales cercanos al umbral (no la pareja más cara). Ningún producto
 * aparece en más de dos ideas.
 */
export function giftIdeas(products: GiftProduct[], max = 3, threshold = FREE_SHIPPING_COP): GiftIdea[] {
  const available = products.filter((p) => p.stock === null || p.stock === undefined || Number(p.stock) > 0);
  const pairs: (GiftIdea & { score: number })[] = [];
  for (let i = 0; i < available.length; i++) {
    for (let j = i + 1; j < available.length; j++) {
      const a = available[i];
      const b = available[j];
      const cafes = [a, b].filter((p) => p.category === 'cafe').length;
      const kind: GiftIdea['kind'] = cafes === 1 ? 'cafe-cacao' : cafes === 2 ? 'dos-cafes' : 'cacao';
      // El café va primero en la pareja mixta.
      const items: [GiftProduct, GiftProduct] = cafes === 1 && b.category === 'cafe' ? [b, a] : [a, b];
      const total = Number(a.price) + Number(b.price);
      const freeShipping = total >= threshold;
      const score =
        (freeShipping ? 3 : 0) +
        (kind === 'cafe-cacao' ? 2 : kind === 'dos-cafes' ? 1.5 : 0) -
        Math.abs(total - threshold) / threshold;
      pairs.push({ kind, items, total, freeShipping, score });
    }
  }
  pairs.sort((x, y) => y.score - x.score || x.total - y.total || x.items[0].id.localeCompare(y.items[0].id));

  const uses = new Map<string, number>();
  const kinds = new Map<string, number>();
  const out: GiftIdea[] = [];
  for (const p of pairs) {
    if (out.length >= max) break;
    if (p.items.some((it) => (uses.get(it.id) ?? 0) >= 2)) continue;
    // Variedad: no más de dos ideas del mismo tipo si hay alternativas.
    if ((kinds.get(p.kind) ?? 0) >= 2 && pairs.some((q) => q.kind !== p.kind && !out.includes(q))) continue;
    p.items.forEach((it) => uses.set(it.id, (uses.get(it.id) ?? 0) + 1));
    kinds.set(p.kind, (kinds.get(p.kind) ?? 0) + 1);
    out.push({ kind: p.kind, items: p.items, total: p.total, freeShipping: p.freeShipping });
  }
  return out;
}

// ─── Para usted ─────────────────────────────────────────────────────────────

export interface NavSummaryOrder {
  reference: string;
  status: string;
  createdAt: string;
  totalCop: number;
  itemCount: number;
  firstItem: { name: string; image: string | null } | null;
}

export interface NavSummarySubscription {
  reference: string;
  productName: string;
  frequencyDays: number;
  status: string;
  nextBillingDate: string | null;
  amountCop: number;
}

export interface NavSummaryFavorite {
  id: string;
  name: string;
  slug: string | null;
  image: string | null;
  price: number;
}

/** Lo que devuelve GET /api/account/nav-summary. */
export interface NavSummary {
  firstName: string | null;
  lastOrder: NavSummaryOrder | null;
  subscription: NavSummarySubscription | null;
  favorites: NavSummaryFavorite[];
}

export interface LocalState {
  cartCount: number;
  cartSubtotal: number;
  recentSearches: string[];
}

export type PersonalBlock = 'order' | 'cart' | 'favorites' | 'recent' | 'free-shipping';

/** Pedidos que el cliente sigue esperando. */
export const ORDER_IN_FLIGHT = ['pending_payment', 'paid', 'processing', 'shipped'];

export const ORDER_STATUS_LABEL: Record<string, string> = {
  pending_payment: 'Pago pendiente',
  paid: 'Pago confirmado',
  processing: 'Preparando',
  shipped: 'En camino',
  delivered: 'Entregado',
  cancelled: 'Cancelado',
  failed: 'Pago fallido',
};

/** Etapa del pedido para la barrita de avance (−1 si no aplica). */
export function orderStage(status: string): number {
  return ['paid', 'processing', 'shipped', 'delivered'].indexOf(status);
}

/**
 * Qué bloques van en la columna "Para usted" del panel de la tienda (máximo
 * dos), del más útil al menos: un pedido en camino, el carrito, los
 * favoritos, las búsquedas recientes. Sin nada propio, el envío gratis.
 */
export function personalBlocks(summary: NavSummary | null, local: LocalState, max = 2): PersonalBlock[] {
  const out: PersonalBlock[] = [];
  if (summary?.lastOrder && ORDER_IN_FLIGHT.includes(summary.lastOrder.status)) out.push('order');
  if (local.cartCount > 0) out.push('cart');
  if (summary?.favorites?.length) out.push('favorites');
  if (local.recentSearches.length) out.push('recent');
  if (!out.length) out.push('free-shipping');
  return out.slice(0, max);
}

/** La suscripción que vale mostrar: activa o en pausa, con fecha. */
export function visibleSubscription(summary: NavSummary | null): NavSummarySubscription | null {
  const s = summary?.subscription;
  if (!s) return null;
  return s.status === 'active' || s.status === 'paused' ? s : null;
}

// ─── Calendario de Suscripción ──────────────────────────────────────────────

export type CalendarPlan =
  | { kind: 'paused' | 'unscheduled' | 'processing' | 'later' }
  | { kind: 'dates'; indices: number[] };

/**
 * Qué muestra el calendario del panel de Suscripción. Los índices cuentan días
 * desde el lunes de la primera semana de la rejilla (`todayIdx` es hoy).
 *
 * - Sin suscripción: el primer pedido sería hoy y luego cada `freq` días.
 * - Con suscripción: desde su próximo cobro. Si ese cobro ya venció (aún no se
 *   procesa) no se proyecta nada, porque el servidor fija la fecha siguiente
 *   desde el día en que cobra: el ciclo viejo no dice cuándo serán.
 * - `later`: el próximo cobro cae después de la rejilla.
 */
export function calendarPlan(o: {
  subscribed: boolean;
  paused: boolean;
  startIdx: number | null;
  freq: number;
  todayIdx: number;
  calDays: number;
}): CalendarPlan {
  if (o.subscribed && o.paused) return { kind: 'paused' };
  const start = o.subscribed ? o.startIdx : o.todayIdx;
  if (start == null || !Number.isFinite(start)) return { kind: 'unscheduled' };
  if (start < o.todayIdx) return { kind: 'processing' };
  if (start >= o.calDays) return { kind: 'later' };
  const step = Math.floor(o.freq);
  // Igual que orderDays(): una frecuencia inválida deja un solo pedido.
  if (!Number.isFinite(step) || step < 1) return { kind: 'dates', indices: [start] };
  const indices: number[] = [];
  for (let i = start; i < o.calDays; i += step) indices.push(i);
  return { kind: 'dates', indices };
}

// ─── Utilidades ─────────────────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
