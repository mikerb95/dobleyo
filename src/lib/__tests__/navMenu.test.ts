import { describe, it, expect } from 'vitest';
import {
  slitInsets,
  insetClip,
  staggerFrom,
  switchDelay,
  SWITCH_INTENT_MS,
  AIM_DELAY_MS,
  freeShippingLeft,
  freeShippingProgress,
  subscriberPrice,
  giftIdeas,
  personalBlocks,
  visibleSubscription,
  orderStage,
  calendarPlan,
  type NavSummary,
  type GiftProduct,
} from '../navMenu.ts';

describe('telón', () => {
  it('la ranura queda justo bajo el botón, en porcentajes', () => {
    expect(slitInsets(360, 504, 1440)).toEqual({ left: 25, right: 65 });
    expect(insetClip(0, 65, 100, 25)).toBe('inset(0% 65% 100% 25%)');
  });

  it('no se sale de 0 a 100', () => {
    expect(slitInsets(-20, 2000, 1440)).toEqual({ left: 0, right: 0 });
  });

  it('lo cercano al botón entra primero', () => {
    expect(staggerFrom(500, 500, 1440)).toBe(0);
    expect(staggerFrom(1300, 500, 1440)).toBeGreaterThan(staggerFrom(800, 500, 1440));
    expect(staggerFrom(5000, 0, 1440)).toBe(0.22);
  });
});

describe('switchDelay', () => {
  it('de lado por la fila de botones cambia casi ya', () => {
    expect(switchDelay([{ x: 400, y: 80, t: 0 }, { x: 480, y: 82, t: 60 }])).toBe(SWITCH_INTENT_MS);
  });

  it('bajando en diagonal hacia el panel espera', () => {
    expect(switchDelay([{ x: 400, y: 70, t: 0 }, { x: 460, y: 110, t: 60 }])).toBe(AIM_DELAY_MS);
  });

  it('sin muestras suficientes usa el retraso corto', () => {
    expect(switchDelay([])).toBe(SWITCH_INTENT_MS);
  });
});

describe('envío y suscripción', () => {
  it('calcula lo que falta para el envío gratis', () => {
    expect(freeShippingLeft(72000)).toBe(48000);
    expect(freeShippingLeft(130000)).toBe(0);
    expect(freeShippingProgress(60000)).toBe(0.5);
    expect(freeShippingProgress(500000)).toBe(1);
  });

  it('precio de suscriptor igual al del backend', () => {
    expect(subscriberPrice(72000, 10)).toBe(64800);
    expect(subscriberPrice(65000, 10, 2)).toBe(117000);
  });
});

describe('giftIdeas', () => {
  const catalog: GiftProduct[] = [
    { id: 'isnos-geisha', name: 'Isnos Geisha', category: 'cafe', price: 72000, stock: 20 },
    { id: 'pitalito-sidra', name: 'Pitalito Sidra', category: 'cafe', price: 65000, stock: 20 },
    { id: 'chocolate-de-mesa', name: 'Chocolate de Mesa', category: 'cacao', price: 26000, stock: 20 },
    { id: 'manteca-de-cacao', name: 'Manteca de Cacao', category: 'cacao', price: 38000, stock: 20 },
    { id: 'barras-de-cacao', name: 'Barras de Cacao', category: 'cacao', price: 12000, stock: 0 },
  ];

  it('propone hasta tres parejas sin repetir de más un producto', () => {
    const ideas = giftIdeas(catalog);
    expect(ideas).toHaveLength(3);
    const count = new Map<string, number>();
    ideas.flatMap((i) => i.items).forEach((p) => count.set(p.id, (count.get(p.id) ?? 0) + 1));
    for (const n of count.values()) expect(n).toBeLessThanOrEqual(2);
  });

  it('primero la que llega al envío gratis (con los precios reales, los dos cafés)', () => {
    const [first] = giftIdeas(catalog);
    expect(first.freeShipping).toBe(true);
    expect(first.kind).toBe('dos-cafes');
    expect(first.total).toBe(137000);
  });

  it('entre las que llegan al envío gratis, prefiere mezclar café y cacao', () => {
    const caro = [...catalog, { id: 'cacao-premium', name: 'Cacao Premium', category: 'cacao', price: 60000, stock: 5 }];
    const [first] = giftIdeas(caro);
    expect(first.freeShipping).toBe(true);
    expect(first.kind).toBe('cafe-cacao');
    expect(first.items[0].category).toBe('cafe');
    expect(first.total).toBe(first.items[0].price + first.items[1].price);
  });

  it('no propone productos agotados', () => {
    const ids = giftIdeas(catalog).flatMap((i) => i.items.map((p) => p.id));
    expect(ids).not.toContain('barras-de-cacao');
  });

  it('con menos de dos productos no inventa nada', () => {
    expect(giftIdeas(catalog.slice(0, 1))).toEqual([]);
  });
});

describe('personalBlocks', () => {
  const empty = { cartCount: 0, cartSubtotal: 0, recentSearches: [] };
  const summary = (o: Partial<NavSummary>): NavSummary => ({
    firstName: 'Ana', lastOrder: null, subscription: null, favorites: [], ...o,
  });
  const order = (status: string) => ({
    reference: 'DY-1', status, createdAt: '2026-12-01', totalCop: 98000, itemCount: 2, firstItem: null,
  });

  it('sin nada propio muestra el envío gratis', () => {
    expect(personalBlocks(null, empty)).toEqual(['free-shipping']);
  });

  it('un pedido en camino va primero, luego el carrito', () => {
    expect(personalBlocks(summary({ lastOrder: order('shipped') }), { ...empty, cartCount: 2 }))
      .toEqual(['order', 'cart']);
  });

  it('un pedido ya entregado no ocupa lugar', () => {
    expect(personalBlocks(summary({ lastOrder: order('delivered') }), empty)).toEqual(['free-shipping']);
  });

  it('favoritos y búsquedas recientes, máximo dos bloques', () => {
    const s = summary({ favorites: [{ id: 'a', name: 'A', slug: 'a', image: null, price: 1 }] });
    expect(personalBlocks(s, { ...empty, cartCount: 1, recentSearches: ['huila'] })).toEqual(['cart', 'favorites']);
    expect(personalBlocks(null, { ...empty, recentSearches: ['huila'] })).toEqual(['recent']);
  });

  it('solo muestra suscripciones activas o en pausa', () => {
    const sub = (status: string) => summary({
      subscription: { reference: 'S1', productName: 'Isnos', frequencyDays: 15, status, nextBillingDate: '2027-01-05', amountCop: 64800 },
    });
    expect(visibleSubscription(sub('active'))?.reference).toBe('S1');
    expect(visibleSubscription(sub('paused'))?.reference).toBe('S1');
    expect(visibleSubscription(sub('cancelled'))).toBeNull();
    expect(visibleSubscription(null)).toBeNull();
  });

  it('etapa del pedido para la barra de avance', () => {
    expect(orderStage('paid')).toBe(0);
    expect(orderStage('shipped')).toBe(2);
    expect(orderStage('pending_payment')).toBe(-1);
  });
});

describe('calendario de Suscripción', () => {
  // Rejilla de 35 días; hoy es miércoles (índice 2).
  const base = { freq: 15, todayIdx: 2, calDays: 35 };

  it('sin suscripción, el primer pedido es hoy y luego cada 15 días', () => {
    expect(calendarPlan({ ...base, subscribed: false, paused: false, startIdx: null })).toEqual({ kind: 'dates', indices: [2, 17, 32] });
  });

  it('con suscripción, arranca en su próximo cobro', () => {
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: 9, freq: 30 })).toEqual({ kind: 'dates', indices: [9] });
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: 2 })).toEqual({ kind: 'dates', indices: [2, 17, 32] });
  });

  it('en pausa no marca pedidos', () => {
    expect(calendarPlan({ ...base, subscribed: true, paused: true, startIdx: 9 })).toEqual({ kind: 'paused' });
  });

  it('un cobro vencido no proyecta el ciclo viejo', () => {
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: 0 })).toEqual({ kind: 'processing' });
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: -40 })).toEqual({ kind: 'processing' });
  });

  it('sin fecha de cobro queda por programar, sin marcas desde hoy', () => {
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: null })).toEqual({ kind: 'unscheduled' });
  });

  it('un cobro después de la rejilla no deja la lista vacía', () => {
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: 35 })).toEqual({ kind: 'later' });
    expect(calendarPlan({ ...base, subscribed: true, paused: false, startIdx: 34 })).toEqual({ kind: 'dates', indices: [34] });
  });

  it('una frecuencia inválida deja un solo pedido, como orderDays()', () => {
    expect(calendarPlan({ ...base, subscribed: false, paused: false, startIdx: null, freq: 0 })).toEqual({ kind: 'dates', indices: [2] });
  });
});
