import { describe, it, expect } from 'vitest';
import {
  emptyState, matches, filterItems, sortItems, facetCounts, flagCount, ratingCounts,
  priceBounds, priceBins, visibleGroups, binHeight, parseState, stateToParams, activeCount, hasRatings,
  type CatalogItem,
} from '../catalog.ts';
import { unitPrice } from '../products.ts';

const noFlags = { fast: false, deal: false, new: true, bestseller: false };
const item = (o: Partial<CatalogItem> & { id: string }): CatalogItem => ({
  cat: 'cacao', origin: null, process: null, roast: null, price: 10000, rating: 0,
  flags: { ...noFlags }, rank: 0, ...o,
});

// El catálogo real de diciembre de 2026: 5 de cacao y 2 cafés del Huila
const ITEMS: CatalogItem[] = [
  item({ id: 'cf-isnos', cat: 'cafe', origin: 'Isnos, Huila', process: 'Lavado', roast: 'Medio', price: 72000, rank: 0 }),
  item({ id: 'cf-pitalito', cat: 'cafe', origin: 'Pitalito, Huila', process: 'Lavado', roast: 'Medio', price: 65000, rank: 1 }),
  item({ id: 'cac-mesa', price: 26000, rank: 2 }),
  item({ id: 'cac-barra', price: 12000, rank: 3 }),
  item({ id: 'cac-polvo', price: 22000, rank: 4 }),
  item({ id: 'cac-grano', price: 16000, rank: 5 }),
  item({ id: 'cac-manteca', price: 38000, rank: 6 }),
];

describe('filtros', () => {
  it('suma opciones dentro de un grupo y cruza grupos distintos', () => {
    const s = emptyState();
    s.groups.cat.add('cafe').add('cacao');
    expect(filterItems(ITEMS, s)).toHaveLength(7);
    s.groups.origin.add('Isnos, Huila');
    expect(filterItems(ITEMS, s).map((i) => i.id)).toEqual(['cf-isnos']);
  });

  it('las banderas se cruzan entre sí', () => {
    const s = emptyState();
    s.flags.add('new');
    expect(filterItems(ITEMS, s)).toHaveLength(7);
    s.flags.add('deal');
    expect(filterItems(ITEMS, s)).toHaveLength(0);
  });

  it('el precio incluye los extremos', () => {
    const s = emptyState();
    s.min = 16000;
    s.max = 26000;
    expect(filterItems(ITEMS, s).map((i) => i.price).sort((a, b) => a - b)).toEqual([16000, 22000, 26000]);
  });

  it('skip omite solo el filtro indicado', () => {
    const s = emptyState();
    s.groups.cat.add('cafe');
    s.max = 20000;
    const barra = ITEMS[3];
    expect(matches(barra, s)).toBe(false);
    expect(matches(barra, s, 'cat')).toBe(true);
    expect(matches(barra, s, 'price')).toBe(false);
  });
});

describe('conteos por opción', () => {
  it('el conteo de una opción ignora las otras de su grupo pero respeta los demás', () => {
    const s = emptyState();
    s.groups.cat.add('cafe');
    const cats = facetCounts(ITEMS, s, 'cat');
    expect(cats.get('cacao')).toBe(5);
    expect(cats.get('cafe')).toBe(2);
    const origins = facetCounts(ITEMS, s, 'origin');
    expect(origins.get('Isnos, Huila')).toBe(1);
  });

  it('una opción que dejaría la rejilla vacía cuenta 0 y sigue en la lista', () => {
    const s = emptyState();
    s.groups.cat.add('cacao');
    expect(facetCounts(ITEMS, s, 'origin').get('Pitalito, Huila')).toBe(0);
  });

  it('las banderas sin productos cuentan 0', () => {
    const s = emptyState();
    expect(flagCount(ITEMS, s, 'deal')).toBe(0);
    expect(flagCount(ITEMS, s, 'fast')).toBe(0);
    expect(flagCount(ITEMS, s, 'new')).toBe(7);
  });

  it('calificación: cuenta por umbral', () => {
    const rated = [item({ id: 'a', rating: 4.5 }), item({ id: 'b', rating: 3.2 }), item({ id: 'c' })];
    const counts = ratingCounts(rated, emptyState());
    expect(counts.get(4)).toBe(1);
    expect(counts.get(3)).toBe(2);
    expect(counts.get(2)).toBe(2);
  });
});

describe('orden', () => {
  it('relevancia respeta el orden del servidor', () => {
    const shuffled = [...ITEMS].reverse();
    expect(sortItems(shuffled, 'relevance').map((i) => i.id)).toEqual(ITEMS.map((i) => i.id));
  });
  it('precio ascendente y descendente', () => {
    expect(sortItems(ITEMS, 'price-asc')[0].id).toBe('cac-barra');
    expect(sortItems(ITEMS, 'price-desc')[0].id).toBe('cf-isnos');
  });
  it('sin calificaciones, ordenar por calificación deja la relevancia', () => {
    expect(hasRatings(ITEMS)).toBe(false);
    expect(sortItems(ITEMS, 'rating-desc').map((i) => i.id)).toEqual(ITEMS.map((i) => i.id));
  });
});

describe('precio', () => {
  it('los límites se redondean al paso', () => {
    expect(priceBounds([item({ id: 'a', price: 12500 }), item({ id: 'b', price: 71200 })])).toEqual({ min: 12000, max: 72000, step: 1000 });
  });
  it('el histograma reparte todos los productos que pasan los demás filtros', () => {
    const b = priceBounds(ITEMS);
    const bins = priceBins(ITEMS, emptyState(), b, 12);
    expect(bins).toHaveLength(12);
    expect(bins.reduce((a, n) => a + n, 0)).toBe(7);
    expect(bins[11]).toBe(1); // el más caro cae en el último tramo, no se sale
    const s = emptyState();
    s.groups.cat.add('cafe');
    s.max = 13000; // el histograma no se filtra por su propio precio
    expect(priceBins(ITEMS, s, b, 12).reduce((a, n) => a + n, 0)).toBe(2);
  });
  it('alto de barra: vacío en 0, uno solo no llena, el máximo sí', () => {
    expect(binHeight(0, 3)).toBe(0);
    expect(binHeight(1, 1)).toBeCloseTo(0.415);
    expect(binHeight(9, 9)).toBe(1);
  });
  it('un catálogo de un solo precio no rompe el histograma', () => {
    const one = [item({ id: 'a', price: 20000 })];
    expect(priceBins(one, emptyState(), priceBounds(one), 8)[0]).toBe(1);
  });
});

describe('grupos visibles', () => {
  it('oculta los grupos de una sola opción y la calificación que no separa', () => {
    const v = visibleGroups(ITEMS);
    expect(v.groups).toEqual(['cat', 'origin']);
    expect(v.price).toBe(true);
    expect(v.rating).toBe(false);
  });
});

describe('URL', () => {
  it('ida y vuelta conserva el estado', () => {
    const s = emptyState();
    s.flags.add('new');
    s.groups.cat.add('cafe');
    s.groups.origin.add('Isnos, Huila');
    s.min = 20000;
    s.sort = 'price-asc';
    const back = parseState(stateToParams(s), ITEMS);
    expect([...back.flags]).toEqual(['new']);
    expect([...back.groups.origin]).toEqual(['Isnos, Huila']);
    expect(back.min).toBe(20000);
    expect(back.max).toBeNull();
    expect(back.sort).toBe('price-asc');
    expect(activeCount(back)).toBe(4);
  });
  it('el estado por defecto no escribe nada', () => {
    expect(stateToParams(emptyState()).toString()).toBe('');
  });
  it('descarta valores que el catálogo ya no tiene y precios inválidos', () => {
    const s = parseState(new URLSearchParams('origin=Narino&cat=cafe&min=abc&max=-5&sort=raro&f=deal,xx&rating=7'), ITEMS);
    expect(s.groups.origin.size).toBe(0);
    expect([...s.groups.cat]).toEqual(['cafe']);
    expect(s.min).toBeNull();
    expect(s.max).toBeNull();
    expect(s.sort).toBe('relevance');
    expect([...s.flags]).toEqual(['deal']);
    expect(s.rating).toBeNull();
  });
  it('un mínimo mayor que el máximo se invierte', () => {
    const s = parseState(new URLSearchParams('min=50000&max=20000'), ITEMS);
    expect([s.min, s.max]).toEqual([20000, 50000]);
  });
});

describe('unitPrice', () => {
  it('precio por 100 g', () => {
    expect(unitPrice({ price: 72000, weight: 250, weight_unit: 'g' })).toEqual({ amount: 28800, per: '100 g' });
    expect(unitPrice({ price: 50000, weight: 1, weight_unit: 'kg' })).toEqual({ amount: 5000, per: '100 g' });
  });
  it('por 100 ml y sin dato', () => {
    expect(unitPrice({ price: 20000, weight: 500, weight_unit: 'ml' })).toEqual({ amount: 4000, per: '100 ml' });
    expect(unitPrice({ price: 20000, weight: 2, weight_unit: 'unidad' })).toBeNull();
    expect(unitPrice({ price: 20000 })).toBeNull();
  });
});
