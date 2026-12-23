/**
 * Funcionamiento del catálogo de la tienda (src/components/shop/Catalog.astro).
 *
 * Oculta y reordena las cards que pintó el servidor (no las vuelve a pintar),
 * recalcula los conteos con src/lib/catalog.ts y guarda el estado en la URL
 * con replaceState: al volver de una ficha los filtros siguen puestos.
 *
 * Avisa al motion (src/scripts/shop/catalog.ts) sobre #shopResults:
 * `shop:beforerender` justo antes de tocar la rejilla y `shop:render` después
 * (con `detail.instant` cuando no debe animarse, como al llegar con filtros en
 * la URL). Sin motion todo funciona igual.
 */
import {
  CATALOG_PARAMS, FLAGS, GROUPS, activeCount, binHeight, cloneState, emptyState, facetCounts,
  filterItems, flagCount, parseState, priceBins, priceBounds, ratingCounts, sortItems, stateToParams,
  type CatalogItem, type CatalogState, type Flag, type Group, type Sort,
} from '../../lib/catalog.ts';
import { formatCop } from '../../lib/money.ts';

interface ClientData {
  lang: 'es' | 'en';
  pageSize: number;
  bins: number;
  items: CatalogItem[];
  labels: { cat: Record<string, string> };
  text: {
    flags: Record<Flag, string>;
    sorts: Record<Sort, string>;
    clearAll: string;
    removeFilter: string;
    from: string;
    upTo: string;
    to: string;
    ratingOpt: string;
    showing: string;
    seeMore: string;
    seeLess: string;
    one: string;
    many: string;
    show: string;
  };
}

const X_ICON =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12"/><path d="M18 6 6 18"/></svg>';

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function initCatalog(): void {
  const root = document.querySelector<HTMLElement>('[data-catalog]');
  if (!root || root.dataset.jsInit) return;
  const dataEl = root.querySelector('[data-catalog-data]');
  const grid = root.querySelector<HTMLElement>('#shopResults');
  if (!dataEl || !grid) return;
  root.dataset.jsInit = '1';

  const D: ClientData = JSON.parse(dataEl.textContent || '{}');
  const T = D.text;
  const items = D.items;
  const fmt = (n: number) => formatCop(n, D.lang);
  const countText = (n: number) => `${n} ${n === 1 ? T.one : T.many}`;

  const $ = <E extends Element = HTMLElement>(sel: string) => root.querySelector<E>(sel);
  const $$ = <E extends Element = HTMLElement>(sel: string) => Array.from(root.querySelectorAll<E>(sel));

  // Cards por id (las pintó el servidor en orden de relevancia)
  const cards = new Map<string, HTMLElement>();
  for (const el of grid.querySelectorAll<HTMLElement>(':scope > [data-pcard]')) cards.set(el.dataset.id ?? '', el);

  const side = $('[data-side]')!;
  const scrim = $('[data-scrim]')!;
  const openBtns = $$<HTMLButtonElement>('[data-open]');
  const bounds = priceBounds(items);
  const priceBox = $('[data-price]');
  const rangeMin = $<HTMLInputElement>('[data-range="min"]');
  const rangeMax = $<HTMLInputElement>('[data-range="max"]');
  const fieldMin = $<HTMLInputElement>('[data-field="min"]');
  const fieldMax = $<HTMLInputElement>('[data-field="max"]');
  const bars = $$('.ctlg__hbar');

  let state: CatalogState = parseState(new URLSearchParams(location.search), items);
  let page = 1;

  // ─── Controles ← estado ─────────────────────────────────────────────────
  function syncControls(): void {
    for (const input of $$<HTMLInputElement>('.ctlg__input')) {
      if (input.name === 'rating') input.checked = state.rating === Number(input.value);
      else if (input.name === 'sort') input.checked = input.value === state.sort;
      else if ((GROUPS as readonly string[]).includes(input.name)) {
        input.checked = state.groups[input.name as Group].has(input.value);
      }
    }
    for (const chip of $$('[data-flag]')) {
      chip.setAttribute('aria-pressed', String(state.flags.has(chip.dataset.flag as Flag)));
    }
    paintPrice(state.min ?? bounds.min, state.max ?? bounds.max);
    paintSort();
  }

  function paintPrice(lo: number, hi: number): void {
    if (!priceBox || !rangeMin || !rangeMax) return;
    const span = bounds.max - bounds.min || 1;
    rangeMin.value = String(lo);
    rangeMax.value = String(hi);
    rangeMin.setAttribute('aria-valuetext', fmt(lo));
    rangeMax.setAttribute('aria-valuetext', fmt(hi));
    priceBox.style.setProperty('--lo', `${((lo - bounds.min) / span) * 100}%`);
    priceBox.style.setProperty('--hi', `${((hi - bounds.min) / span) * 100}%`);
    if (fieldMin && document.activeElement !== fieldMin) fieldMin.value = fmt(lo);
    if (fieldMax && document.activeElement !== fieldMax) fieldMax.value = fmt(hi);
    const w = span / bars.length;
    bars.forEach((bar, i) => {
      const a = bounds.min + i * w;
      const b = a + w;
      bar.toggleAttribute('data-in', b >= lo && a <= hi);
    });
  }

  function paintSort(): void {
    const value = $('[data-sort-value]');
    if (value) value.textContent = T.sorts[state.sort];
    for (const li of $$('[role="option"]')) li.setAttribute('aria-selected', String(li.dataset.value === state.sort));
  }

  function setNumber(el: Element | null, text: string): void {
    if (!el || el.textContent === text) return;
    el.textContent = text;
    el.classList.remove('is-roll');
    // Reinicia la animación sin leer el layout: una clase nueva en el siguiente cuadro
    requestAnimationFrame(() => el.classList.add('is-roll'));
  }

  // ─── Pintar ─────────────────────────────────────────────────────────────
  function render(instant = false): void {
    const filtered = sortItems(filterItems(items, state), state.sort);
    const limit = D.pageSize * page;
    const shown = new Set(filtered.slice(0, limit).map((it) => it.id));

    if (!instant) grid!.dispatchEvent(new CustomEvent('shop:beforerender'));

    // Orden: los que se ven primero (en el orden elegido), luego el resto
    const order = [...filtered.map((it) => it.id), ...sortItems(items, 'relevance').map((it) => it.id).filter((id) => !shown.has(id))];
    const current = Array.from(grid!.children).map((el) => (el as HTMLElement).dataset.id);
    const desired = [...new Set(order)].map((id) => cards.get(id)).filter(Boolean) as HTMLElement[];
    if (desired.some((el, i) => current[i] !== el.dataset.id)) grid!.append(...desired);
    for (const [id, el] of cards) el.hidden = !shown.has(id);

    // Conteos por opción
    for (const g of GROUPS) {
      const counts = facetCounts(items, state, g);
      for (const input of $$<HTMLInputElement>(`.ctlg__input[name="${g}"]`)) paintOption(input, counts.get(input.value) ?? 0);
    }
    const rc = ratingCounts(items, state);
    for (const input of $$<HTMLInputElement>('.ctlg__input[name="rating"]')) paintOption(input, rc.get(Number(input.value)) ?? 0);

    for (const chip of $$<HTMLButtonElement>('[data-flag]')) {
      const f = chip.dataset.flag as Flag;
      const n = flagCount(items, state, f);
      setNumber(chip.querySelector('[data-n]'), String(n));
      chip.disabled = n === 0 && !state.flags.has(f);
    }

    // Histograma: los demás filtros cambian dónde hay productos
    if (bars.length) {
      const bins = priceBins(items, state, bounds, bars.length);
      const max = Math.max(1, ...bins);
      bars.forEach((bar, i) => bar.style.setProperty('--h', String(binHeight(bins[i], max))));
    }

    // Cuántos hay marcados por grupo
    for (const section of $$('[data-group]')) {
      const g = section.dataset.group!;
      const n = (GROUPS as readonly string[]).includes(g)
        ? state.groups[g as Group].size
        : g === 'price'
          ? Number(state.min != null || state.max != null)
          : Number(state.rating != null);
      const sel = section.querySelector<HTMLElement>('[data-sel]');
      if (sel) {
        sel.hidden = n === 0;
        sel.textContent = String(n);
      }
    }

    const active = activeCount(state);
    for (const badge of $$('[data-active-count]')) {
      badge.hidden = active === 0;
      badge.textContent = String(active);
    }
    $$('[data-clear], [data-clear-all]').forEach((b) => (b.hidden = active === 0));
    const footClear = $<HTMLButtonElement>('[data-clear-foot]');
    if (footClear) footClear.disabled = active === 0;

    paintApplied();
    setNumber($('[data-total]'), countText(filtered.length));
    const show = $('[data-show]');
    if (show) show.textContent = `${T.show} ${countText(filtered.length)}`;
    const announce = $('[data-announce]');
    if (announce && !instant) announce.textContent = countText(filtered.length);

    const empty = $('[data-empty]');
    if (empty) empty.hidden = filtered.length > 0;

    const pager = $('[data-pager]');
    if (pager) {
      const visible = Math.min(limit, filtered.length);
      pager.hidden = filtered.length <= limit;
      const text = $('[data-pager-text]');
      if (text) text.textContent = T.showing.replace('{a}', String(visible)).replace('{b}', String(filtered.length));
      $('[data-pager-fill]')?.style.setProperty('--p', `${(visible / Math.max(1, filtered.length)) * 100}%`);
    }

    writeUrl();
    grid!.dispatchEvent(new CustomEvent('shop:render', { detail: { instant } }));
  }

  function paintOption(input: HTMLInputElement, n: number): void {
    const label = input.closest<HTMLElement>('[data-opt]');
    setNumber(label?.querySelector('[data-n]') ?? null, String(n));
    const empty = n === 0 && !input.checked;
    input.disabled = empty;
    label?.classList.toggle('is-empty', empty);
  }

  /** Filtros aplicados como píldoras; se conservan las que siguen para no repetir su entrada. */
  function paintApplied(): void {
    const list = $('[data-applied]');
    if (!list) return;
    const wanted: { key: string; text: string }[] = [];
    for (const f of FLAGS) if (state.flags.has(f)) wanted.push({ key: `flag:${f}`, text: T.flags[f] });
    for (const g of GROUPS) {
      for (const v of state.groups[g]) wanted.push({ key: `${g}:${v}`, text: g === 'cat' ? D.labels.cat[v] ?? v : v });
    }
    if (state.min != null || state.max != null) {
      const text =
        state.min != null && state.max != null
          ? `${fmt(state.min)} ${T.to} ${fmt(state.max)}`
          : state.min != null
            ? `${T.from} ${fmt(state.min)}`
            : `${T.upTo} ${fmt(state.max!)}`;
      wanted.push({ key: 'price', text });
    }
    if (state.rating != null) wanted.push({ key: 'rating', text: T.ratingOpt.replace('{n}', String(state.rating)) });

    const existing = new Map(Array.from(list.children).map((li) => [(li as HTMLElement).dataset.key, li as HTMLElement]));
    const next: HTMLElement[] = [];
    for (const w of wanted) {
      let li = existing.get(w.key);
      if (!li || li.dataset.text !== w.text) {
        li = document.createElement('li');
        li.className = 'ctlg__pill';
        li.dataset.key = w.key;
        li.dataset.text = w.text;
        li.innerHTML = `<span>${esc(w.text)}</span><button type="button" data-remove="${esc(w.key)}" aria-label="${esc(`${T.removeFilter}: ${w.text}`)}">${X_ICON}</button>`;
      }
      next.push(li);
    }
    list.replaceChildren(...next);
  }

  function writeUrl(): void {
    const url = new URL(location.href);
    for (const k of CATALOG_PARAMS) url.searchParams.delete(k);
    stateToParams(state).forEach((v, k) => url.searchParams.append(k, v));
    if (url.href !== location.href) history.replaceState(history.state, '', url);
  }

  function commit(mutate: (s: CatalogState) => void): void {
    const next = cloneState(state);
    mutate(next);
    state = next;
    page = 1;
    syncControls();
    render();
  }

  // ─── Eventos: opciones ──────────────────────────────────────────────────
  // Un radio de calificación ya marcado se desmarca al volver a tocarlo
  let ratingWas: string | null = null;
  side.addEventListener('pointerdown', (e) => {
    const input = (e.target as HTMLElement).closest('label')?.querySelector<HTMLInputElement>('input[name="rating"]');
    ratingWas = input?.checked ? input.value : null;
  });
  side.addEventListener('click', (e) => {
    const input = e.target as HTMLInputElement;
    if (input.name === 'rating' && ratingWas === input.value) {
      ratingWas = null;
      commit((s) => (s.rating = null));
    }
  });

  side.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.classList.contains('ctlg__input')) return;
    if (t.name === 'sort') {
      commit((s) => (s.sort = t.value as Sort));
    } else if (t.name === 'rating') {
      commit((s) => (s.rating = t.checked ? Number(t.value) : null));
    } else if ((GROUPS as readonly string[]).includes(t.name)) {
      commit((s) => {
        const set = s.groups[t.name as Group];
        t.checked ? set.add(t.value) : set.delete(t.value);
      });
    }
  });

  // Acordeones y "ver más"
  side.addEventListener('click', (e) => {
    const head = (e.target as HTMLElement).closest<HTMLButtonElement>('.ctlg__group-head');
    if (head) {
      head.setAttribute('aria-expanded', String(head.getAttribute('aria-expanded') !== 'true'));
      return;
    }
    const more = (e.target as HTMLElement).closest<HTMLButtonElement>('[data-more-opts]');
    if (more) {
      const list = more.parentElement?.querySelector('[data-list]');
      const open = !list?.classList.contains('is-expanded');
      list?.classList.toggle('is-expanded', open);
      more.setAttribute('aria-expanded', String(open));
      const extra = list?.querySelectorAll('[data-extra]').length ?? 0;
      more.textContent = open ? T.seeLess : `${T.seeMore} (${extra})`;
    }
  });

  // ─── Precio ─────────────────────────────────────────────────────────────
  let priceTimer = 0;
  function readRange(changed: 'min' | 'max'): [number, number] {
    let lo = Number(rangeMin!.value);
    let hi = Number(rangeMax!.value);
    if (lo > hi) {
      if (changed === 'min') lo = hi;
      else hi = lo;
    }
    return [lo, hi];
  }
  function commitPrice(lo: number, hi: number): void {
    commit((s) => {
      s.min = lo <= bounds.min ? null : lo;
      s.max = hi >= bounds.max ? null : hi;
    });
  }
  for (const [input, which] of [[rangeMin, 'min'], [rangeMax, 'max']] as const) {
    if (!input) continue;
    input.addEventListener('input', () => {
      const [lo, hi] = readRange(which);
      paintPrice(lo, hi);
      clearTimeout(priceTimer);
      priceTimer = window.setTimeout(() => commitPrice(lo, hi), 180);
    });
  }
  for (const [field, which] of [[fieldMin, 'min'], [fieldMax, 'max']] as const) {
    if (!field) continue;
    const apply = () => {
      const raw = Number(field.value.replace(/\D/g, ''));
      let lo = state.min ?? bounds.min;
      let hi = state.max ?? bounds.max;
      const v = Number.isFinite(raw) && field.value.trim() ? Math.min(bounds.max, Math.max(bounds.min, raw)) : which === 'min' ? bounds.min : bounds.max;
      if (which === 'min') lo = Math.min(v, hi);
      else hi = Math.max(v, lo);
      field.value = fmt(which === 'min' ? lo : hi);
      commitPrice(lo, hi);
    };
    field.addEventListener('change', apply);
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        apply();
      }
    });
    field.addEventListener('focus', () => field.select());
  }

  // ─── Filtros rápidos, píldoras, limpiar y "mostrar más" ────────────────
  root.addEventListener('click', (e) => {
    const target = e.target as HTMLElement;
    const chip = target.closest<HTMLButtonElement>('[data-flag]');
    if (chip && !chip.disabled) {
      const f = chip.dataset.flag as Flag;
      commit((s) => (s.flags.has(f) ? s.flags.delete(f) : s.flags.add(f)));
      return;
    }
    const remove = target.closest<HTMLButtonElement>('[data-remove]');
    if (remove) {
      const key = remove.dataset.remove ?? '';
      const [kind, ...rest] = key.split(':');
      const value = rest.join(':');
      // El foco pasa a la píldora vecina o al total para no perderse
      const li = remove.closest('li');
      const neighbor = (li?.nextElementSibling ?? li?.previousElementSibling)?.querySelector<HTMLButtonElement>('button');
      commit((s) => {
        if (kind === 'flag') s.flags.delete(value as Flag);
        else if (kind === 'price') s.min = s.max = null;
        else if (kind === 'rating') s.rating = null;
        else if ((GROUPS as readonly string[]).includes(kind)) s.groups[kind as Group].delete(value);
      });
      const again = neighbor?.dataset.remove ? root.querySelector<HTMLButtonElement>(`[data-remove="${CSS.escape(neighbor.dataset.remove)}"]`) : null;
      (again ?? $<HTMLButtonElement>('[data-clear-all]:not([hidden])') ?? grid)?.focus?.({ preventScroll: true });
      return;
    }
    if (target.closest('[data-clear], [data-clear-all], [data-clear-empty], [data-clear-foot]')) {
      commit((s) => {
        const keep = s.sort;
        Object.assign(s, emptyState());
        s.sort = keep;
      });
      return;
    }
    if (target.closest('[data-more]')) {
      page++;
      render();
    }
  });

  // ─── Orden (lista desplegable accesible) ────────────────────────────────
  const sortBtn = $<HTMLButtonElement>('[data-sort-btn]');
  const sortList = $('#ctlgSortList');
  const options = $$('[role="option"]');
  let activeIdx = 0;

  function setActive(i: number): void {
    activeIdx = (i + options.length) % options.length;
    options.forEach((o, j) => o.classList.toggle('is-active', j === activeIdx));
    sortList?.setAttribute('aria-activedescendant', options[activeIdx]?.id ?? '');
  }
  function openSort(): void {
    if (!sortList || !sortBtn) return;
    sortList.hidden = false;
    sortBtn.setAttribute('aria-expanded', 'true');
    setActive(Math.max(0, options.findIndex((o) => o.dataset.value === state.sort)));
    sortList.focus({ preventScroll: true });
  }
  function closeSort(focusBtn = true): void {
    if (!sortList || sortList.hidden) return;
    sortList.hidden = true;
    sortBtn?.setAttribute('aria-expanded', 'false');
    if (focusBtn) sortBtn?.focus({ preventScroll: true });
  }
  function pickSort(i: number): void {
    const v = options[i]?.dataset.value as Sort | undefined;
    closeSort();
    if (v && v !== state.sort) commit((s) => (s.sort = v));
  }
  sortBtn?.addEventListener('click', () => (sortList?.hidden ? openSort() : closeSort()));
  sortBtn?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      openSort();
    }
  });
  sortList?.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') setActive(activeIdx + 1);
    else if (e.key === 'ArrowUp') setActive(activeIdx - 1);
    else if (e.key === 'Home') setActive(0);
    else if (e.key === 'End') setActive(options.length - 1);
    else if (e.key === 'Enter' || e.key === ' ') pickSort(activeIdx);
    else if (e.key === 'Escape') closeSort();
    else if (e.key === 'Tab') closeSort(false);
    else return;
    e.preventDefault();
  });
  sortList?.addEventListener('click', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
    if (li) pickSort(options.indexOf(li));
  });
  sortList?.addEventListener('pointermove', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLElement>('[role="option"]');
    if (li) setActive(options.indexOf(li));
  });
  const onDocDown = (e: PointerEvent) => {
    if (!sortList?.hidden && !(e.target as HTMLElement).closest('[data-sort]')) closeSort(false);
  };
  document.addEventListener('pointerdown', onDocDown);

  // ─── Panel inferior (celular y tablet) ──────────────────────────────────
  const desktop = window.matchMedia('(min-width: 1024px)');
  let lastFocus: HTMLElement | null = null;

  function openSheet(): void {
    if (desktop.matches) return;
    lastFocus = document.activeElement as HTMLElement | null;
    scrim.hidden = false;
    side.setAttribute('role', 'dialog');
    side.setAttribute('aria-modal', 'true');
    document.documentElement.classList.add('ctlg-lock');
    openBtns.forEach((b) => b.setAttribute('aria-expanded', 'true'));
    // Un cuadro después para que la transición parta del estado cerrado
    requestAnimationFrame(() => {
      root!.classList.add('is-open');
      $<HTMLButtonElement>('[data-close]')?.focus({ preventScroll: true });
    });
  }
  function closeSheet(restore = true): void {
    if (!root!.classList.contains('is-open')) return;
    root!.classList.remove('is-open', 'is-dragging');
    side.style.removeProperty('--drag');
    side.removeAttribute('role');
    side.removeAttribute('aria-modal');
    document.documentElement.classList.remove('ctlg-lock');
    openBtns.forEach((b) => b.setAttribute('aria-expanded', 'false'));
    window.setTimeout(() => {
      if (!root!.classList.contains('is-open')) scrim.hidden = true;
    }, 350);
    if (restore) (lastFocus ?? openBtns[0])?.focus({ preventScroll: true });
  }

  openBtns.forEach((b) => b.addEventListener('click', openSheet));

  // Barra pegajosa (tablet y escritorio): opaca solo mientras está pegada.
  // Botón flotante (celular): aparece cuando la barra quedó arriba y la
  // rejilla sigue en pantalla. Dos observers, sin leer el layout al hacer scroll.
  const bar = $('[data-bar]');
  const sentinel = $('[data-sentinel]');
  const float = $<HTMLButtonElement>('[data-float]');
  let barAbove = false;
  let mainInView = false;
  const paintFloat = () => {
    const on = barAbove && mainInView;
    root!.classList.toggle('is-float', on);
    if (float) float.tabIndex = on ? 0 : -1;
  };
  const stickIo = new IntersectionObserver(
    ([entry]) => {
      // La barra se pega bajo el header (hasta ~93 px): margen de 100 px
      const passed = !entry.isIntersecting && entry.boundingClientRect.top < 100;
      bar?.classList.toggle('is-stuck', passed);
      barAbove = passed;
      paintFloat();
    },
    { rootMargin: '-100px 0px 0px 0px' },
  );
  if (sentinel) stickIo.observe(sentinel);
  const mainIo = new IntersectionObserver(
    ([entry]) => {
      mainInView = entry.isIntersecting;
      paintFloat();
    },
    { rootMargin: '0px 0px -30% 0px' },
  );
  mainIo.observe(grid);
  scrim.addEventListener('click', () => closeSheet());
  for (const b of $$('[data-close]')) b.addEventListener('click', () => closeSheet());
  const onMq = () => {
    if (desktop.matches) closeSheet(false);
  };
  desktop.addEventListener('change', onMq);

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      if (sortList && !sortList.hidden) return; // lo maneja la lista
      if (root!.classList.contains('is-open')) closeSheet();
      return;
    }
    // Foco atrapado dentro del panel abierto
    if (e.key === 'Tab' && root!.classList.contains('is-open')) {
      const focusables = Array.from(
        side.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])'),
      ).filter((el) => !el.closest('[hidden]') && el.getClientRects().length > 0);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  document.addEventListener('keydown', onKey);

  // Arrastrar hacia abajo desde la cabecera cierra el panel
  const head = side.querySelector<HTMLElement>('.ctlg__side-head');
  let dragY0 = 0;
  let dragT0 = 0;
  let dragging = false;
  head?.addEventListener('pointerdown', (e) => {
    if (desktop.matches || !root!.classList.contains('is-open')) return;
    if ((e.target as HTMLElement).closest('button')) return;
    dragging = true;
    dragY0 = e.clientY;
    dragT0 = performance.now();
    head.setPointerCapture(e.pointerId);
    root!.classList.add('is-dragging');
  });
  head?.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    side.style.setProperty('--drag', `${Math.max(0, e.clientY - dragY0)}px`);
  });
  const endDrag = (e: PointerEvent) => {
    if (!dragging) return;
    dragging = false;
    const dy = Math.max(0, e.clientY - dragY0);
    const speed = dy / Math.max(1, performance.now() - dragT0);
    root!.classList.remove('is-dragging');
    if (dy > 110 || speed > 0.6) closeSheet();
    else side.style.removeProperty('--drag');
  };
  head?.addEventListener('pointerup', endDrag);
  head?.addEventListener('pointercancel', endDrag);
  head?.style.setProperty('touch-action', 'none');

  // Limpieza al salir de la página con el ClientRouter
  document.addEventListener(
    'astro:before-swap',
    () => {
      document.removeEventListener('pointerdown', onDocDown);
      document.removeEventListener('keydown', onKey);
      desktop.removeEventListener('change', onMq);
      stickIo.disconnect();
      mainIo.disconnect();
      document.documentElement.classList.remove('ctlg-lock');
    },
    { once: true },
  );

  // Arranque: con filtros en la URL se aplican sin animar
  syncControls();
  render(true);
}
