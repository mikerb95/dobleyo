/**
 * Controlador del mega menú (niveles medio y alto). Se descarga solo cuando el
 * arranque de MegaMenu.astro decide que el equipo puede con él.
 *
 * - Engancha los enlaces del header real que tienen panel (Tienda, Cacao,
 *   Suscripción, Regalos, Blog) sin cambiar su comportamiento: siguen siendo
 *   enlaces que navegan.
 * - Intención: abre tras un momento quieto sobre el botón, no se cierra al
 *   bajar en diagonal hacia el panel y espera antes de cambiar si el cursor
 *   solo roza un botón vecino (src/lib/navMenu.ts).
 * - Precarga: la página del botón al abrir y la de cada enlace del panel
 *   cuando el cursor se detiene sobre él (<link rel="prefetch">).
 * - "Para usted": carrito, búsquedas recientes y, con sesión, el resumen de
 *   la cuenta (último pedido, suscripción, favoritos).
 * - Teclado: Flecha abajo o Espacio abre y entra al panel, Tab recorre y sale
 *   al siguiente botón, Esc cierra y vuelve al botón.
 *
 * El movimiento lo pone un adaptador: CSS en el medio, GSAP + canvas en el
 * alto (./alto.ts, que se descarga aparte).
 */
import type { Tier } from '../../lib/navTier.ts';
import {
  OPEN_INTENT_MS,
  CLOSE_GRACE_MS,
  switchDelay,
  personalBlocks,
  visibleSubscription,
  freeShippingLeft,
  freeShippingProgress,
  orderStage,
  ORDER_STATUS_LABEL,
  calendarPlan,
  type NavSummary,
  type PointerSample,
  type PersonalBlock,
} from '../../lib/navMenu.ts';
import { addDays } from '../../lib/subscription.ts';
import { formatCop } from '../../lib/money.ts';

// ─── Adaptadores de movimiento ──────────────────────────────────────────────

export interface AdapterContext {
  root: HTMLElement;
  header: HTMLElement;
  sheet: HTMLElement;
  backdrop: HTMLElement;
  /** El equipo no sostiene la animación: el controlador baja de nivel. */
  onSlow: (reason: string) => void;
}

export interface Adapter {
  open(panel: HTMLElement, trigger: HTMLElement): void;
  swap(from: HTMLElement, to: HTMLElement, trigger: HTMLElement, dir: 1 | -1): void;
  close(panel: HTMLElement, trigger: HTMLElement, done: () => void): void;
  /** Ajusta el alto de la hoja al panel activo (cambió su contenido). */
  fit(panel: HTMLElement): void;
  /** Intervalos entre fotogramas mientras el nivel hace su trabajo típico. */
  benchmark(ms: number): Promise<number[]>;
  destroy(): void;
}

/** Intervalos de requestAnimationFrame durante `ms`. */
export function sampleFrames(ms: number, onFrame?: () => void): Promise<number[]> {
  return new Promise((resolve) => {
    const deltas: number[] = [];
    let last = 0;
    let start = 0;
    const tick = (t: number) => {
      if (!start) start = t;
      if (last) deltas.push(t - last);
      last = t;
      onFrame?.();
      if (t - start < ms && !document.hidden) requestAnimationFrame(tick);
      else resolve(deltas);
    };
    requestAnimationFrame(tick);
  });
}

function createMedio(ctx: AdapterContext): Adapter {
  // Todo el movimiento está en el CSS de .mm[data-tier="medio"].
  const fit = (panel: HTMLElement) => {
    ctx.sheet.style.height = `${panel.offsetHeight}px`;
  };
  return {
    open: (panel) => fit(panel),
    swap: (from, to) => {
      fit(to);
      window.setTimeout(() => from.classList.remove('is-leaving'), 220);
    },
    close: (_panel, _trigger, done) => window.setTimeout(done, 240),
    fit,
    benchmark: (ms) => sampleFrames(ms),
    destroy: () => {
      ctx.sheet.style.height = '';
    },
  };
}

async function createAdapter(tier: Tier, ctx: AdapterContext): Promise<Adapter> {
  if (tier === 'alto') {
    try {
      const { createAlto } = await import('./alto.ts');
      return await createAlto(ctx);
    } catch (err) {
      // Si el módulo del alto no carga, el menú sigue en el medio.
      console.error('[megamenu] nivel alto no disponible', err);
    }
  }
  return createMedio(ctx);
}

// ─── Utilidades ─────────────────────────────────────────────────────────────

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const cop = (n: number) => formatCop(n, 'es');

const norm = (path: string) => {
  let p = path.replace(/^\/en(?=\/|$)/, '') || '/';
  if (p.length > 1) p = p.replace(/\/$/, '');
  return p;
};

const shortDate = (d: Date) =>
  d.toLocaleDateString('es-CO', { day: 'numeric', month: 'short' }).replace('.', '');

const monthShort = (d: Date) => d.toLocaleDateString('es-CO', { month: 'short' }).replace('.', '');
const longDate = (d: Date) =>
  d.toLocaleDateString('es-CO', { weekday: 'long', day: 'numeric', month: 'long' });

/** "2027-01-05" o "2027-01-05 10:00:00" como fecha local, sin corrimiento de zona. */
function parseDay(s: string | null): Date | null {
  if (!s) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return null;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function readRecentSearches(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem('dy-search-recent') || '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string').slice(0, 5) : [];
  } catch {
    return [];
  }
}

const FOCUSABLE = 'a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])';

// ─── Controlador ────────────────────────────────────────────────────────────

export interface Controller {
  setTier(t: Tier): void;
  benchmark(ms: number): Promise<number[]>;
  destroy(): void;
}

const NOOP: Controller = { setTier() {}, benchmark: () => Promise.resolve([]), destroy() {} };

export async function install(
  root: HTMLElement,
  initialTier: Tier,
  onDowngrade: (reason: string) => void
): Promise<Controller> {
  const header = document.querySelector<HTMLElement>('.site-header');
  const nav = header?.querySelector<HTMLElement>('.nav');
  const sheet = root.querySelector<HTMLElement>('#mmSheet');
  const stack = root.querySelector<HTMLElement>('[data-mm-stack]');
  const backdrop = root.querySelector<HTMLElement>('[data-mm-backdrop]');
  const tpl = root.querySelector<HTMLTemplateElement>('template#mmTpl');
  const iconTpl = root.querySelector<HTMLTemplateElement>('template#mmIcons');
  if (!header || !nav || !sheet || !stack || !backdrop || !tpl || initialTier === 'basico') return NOOP;

  const freeShipping = Number(root.dataset.freeShipping) || 120000;
  // Medios de pago de la pasarela activa (los arma el servidor, como el pie).
  const payText = root.dataset.pay || 'tarjeta o PSE';
  const icon = (name: string) =>
    iconTpl?.content.querySelector(`[data-icon="${name}"]`)?.innerHTML ?? '';

  // Los paneles se clonan una sola vez: aquí empiezan a cargar sus imágenes.
  stack.append(tpl.content.cloneNode(true));
  const panels = new Map<string, HTMLElement>();
  stack.querySelectorAll<HTMLElement>('[data-panel]').forEach((p) => panels.set(p.dataset.panel!, p));

  const navLinks = [...nav.querySelectorAll<HTMLAnchorElement>('a')];
  const triggers = new Map<HTMLAnchorElement, HTMLElement>();
  for (const a of navLinks) {
    const panel = panels.get(norm(new URL(a.href, location.href).pathname));
    if (!panel) continue;
    triggers.set(a, panel);
    a.setAttribute('aria-expanded', 'false');
    a.setAttribute('aria-controls', panel.id);
  }
  if (!triggers.size) return NOOP;

  const ac = new AbortController();
  const on = <K extends keyof HTMLElementEventMap>(
    el: EventTarget,
    type: K | string,
    fn: (e: any) => void,
    opts: AddEventListenerOptions = {}
  ) => el.addEventListener(type, fn, { ...opts, signal: ac.signal });

  let tier: Tier = initialTier;
  let adapter: Adapter;
  const ctx: AdapterContext = {
    root,
    header,
    sheet,
    backdrop,
    onSlow: (reason) => {
      if (tier !== 'alto') return;
      close();
      onDowngrade(reason);
    },
  };
  adapter = await createAdapter(tier, ctx);
  root.dataset.tier = tier;
  root.classList.add('is-ready');

  // ── Estado ──
  let current: HTMLAnchorElement | null = null;
  let intentTimer = 0;
  let closeTimer = 0;
  let scrollAtOpen = 0;
  const samples: PointerSample[] = [];

  const clearIntent = () => window.clearTimeout(intentTimer);
  const clearClose = () => window.clearTimeout(closeTimer);
  const scheduleClose = (ms: number) => {
    clearClose();
    closeTimer = window.setTimeout(() => close(), ms);
  };

  function setExpanded(a: HTMLAnchorElement, on: boolean) {
    a.setAttribute('aria-expanded', on ? 'true' : 'false');
  }

  function show(a: HTMLAnchorElement) {
    clearIntent();
    clearClose();
    const panel = triggers.get(a);
    if (!panel || current === a) return;
    renderDynamic(panel);

    if (!current) {
      scrollAtOpen = window.scrollY;
      // Si se reabre mientras se cerraba, solo queda activo el panel nuevo.
      panels.forEach((p) => p !== panel && p.classList.remove('is-active', 'is-leaving'));
      current = a;
      setExpanded(a, true);
      panel.classList.add('is-active');
      root.classList.remove('is-closing');
      root.classList.add('is-open');
      document.documentElement.classList.add('mm-open');
      adapter.open(panel, a);
    } else {
      const prev = current;
      const prevPanel = triggers.get(prev)!;
      current = a;
      setExpanded(prev, false);
      setExpanded(a, true);
      const dir: 1 | -1 = a.getBoundingClientRect().left >= prev.getBoundingClientRect().left ? 1 : -1;
      prevPanel.classList.remove('is-active');
      prevPanel.classList.add('is-leaving');
      panel.classList.remove('is-leaving');
      panel.classList.add('is-active');
      adapter.swap(prevPanel, panel, a, dir);
    }
    safePrefetch(a.href);
    resizeObs.disconnect();
    resizeObs.observe(panel);
  }

  function close(focusTrigger = false) {
    clearIntent();
    clearClose();
    if (!current) return;
    const a = current;
    const panel = triggers.get(a)!;
    current = null;
    setExpanded(a, false);
    resizeObs.disconnect();
    root.classList.remove('is-open');
    root.classList.add('is-closing');
    document.documentElement.classList.remove('mm-open');
    adapter.close(panel, a, () => {
      if (current) return;
      root.classList.remove('is-closing');
      panel.classList.remove('is-active', 'is-leaving');
    });
    if (focusTrigger) a.focus();
  }

  // El contenido de "Para usted" cambia de alto: la hoja lo sigue.
  const resizeObs = new ResizeObserver(() => {
    if (current) adapter.fit(triggers.get(current)!);
  });

  // ── Precarga ──
  // <link rel="prefetch">, lo mismo que hace astro:prefetch por dentro (ese
  // módulo exige activar `prefetch` en astro.config para todo el sitio).
  // No precarga con ahorro de datos ni en redes 2G.
  const prefetched = new Set<string>();
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  const canPrefetch = !conn?.saveData && !/2g/.test(conn?.effectiveType ?? '');
  function safePrefetch(href: string) {
    if (!canPrefetch) return;
    try {
      const url = new URL(href, location.href);
      url.hash = '';
      if (url.origin !== location.origin || prefetched.has(url.href) || url.pathname === location.pathname) return;
      prefetched.add(url.href);
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.href = url.href;
      document.head.append(link);
    } catch (_) {}
  }

  // ── Cursor ──
  on(document, 'pointermove', (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const t = performance.now();
    samples.push({ x: e.clientX, y: e.clientY, t });
    while (samples.length && t - samples[0].t > 90) samples.shift();
  }, { passive: true });

  on(nav, 'pointerover', (e: PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    const a = (e.target as Element).closest?.('a') as HTMLAnchorElement | null;
    if (!a || !nav.contains(a)) return;
    clearIntent();
    if (triggers.has(a)) {
      clearClose();
      if (current === a) return;
      const delay = current ? switchDelay(samples) : OPEN_INTENT_MS;
      intentTimer = window.setTimeout(() => show(a), delay);
    } else if (current) {
      // Inicio o Envíos: no tienen panel.
      scheduleClose(160);
    }
  });

  on(nav, 'pointerout', (e: PointerEvent) => {
    const from = (e.target as Element).closest?.('a');
    const to = (e.relatedTarget as Element | null)?.closest?.('a');
    if (from && from !== to) clearIntent();
  });

  // Logo y acciones (buscar, idioma, carrito, cuenta): cierran el panel.
  header.querySelectorAll<HTMLElement>('.brand, .actions').forEach((el) =>
    on(el, 'pointerenter', (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && current) scheduleClose(160);
    })
  );

  // Salir de la zona (header + panel) con una gracia corta.
  const inZone = (el: EventTarget | null) =>
    el instanceof Node && (header.contains(el) || sheet.contains(el));
  on(header, 'pointerleave', (e: PointerEvent) => {
    clearIntent();
    if (current && !inZone(e.relatedTarget)) scheduleClose(CLOSE_GRACE_MS);
  });
  on(sheet, 'pointerleave', (e: PointerEvent) => {
    if (current && !inZone(e.relatedTarget)) scheduleClose(CLOSE_GRACE_MS);
  });
  on(sheet, 'pointerenter', () => clearClose());
  on(backdrop, 'click', () => close());

  // Enlaces del panel: precarga cuando el cursor se detiene encima.
  let linkTimer = 0;
  on(sheet, 'pointerover', (e: PointerEvent) => {
    const link = (e.target as Element).closest?.('a[data-mm-link]') as HTMLAnchorElement | null;
    window.clearTimeout(linkTimer);
    if (link) linkTimer = window.setTimeout(() => safePrefetch(link.href), 80);
  });
  on(sheet, 'click', (e: MouseEvent) => {
    const target = e.target as Element;
    const add = target.closest?.('[data-mm-add]') as HTMLButtonElement | null;
    if (add) {
      addToCart(add);
      return;
    }
    const freq = target.closest?.('[data-freq]') as HTMLButtonElement | null;
    if (freq) {
      setFrequency(freq);
      return;
    }
    if (target.closest?.('a[href]')) close();
  });

  // ── Teclado ──
  on(nav, 'keydown', (e: KeyboardEvent) => {
    const a = (e.target as Element).closest?.('a') as HTMLAnchorElement | null;
    if (!a || !triggers.has(a)) return;
    if (e.key === 'ArrowDown' || e.key === ' ') {
      e.preventDefault();
      show(a);
      requestAnimationFrame(() => focusables(triggers.get(a)!)[0]?.focus());
    }
  });

  function focusables(panel: HTMLElement) {
    return [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
      (el) => !el.closest('[hidden]') && el.getClientRects().length > 0
    );
  }

  on(sheet, 'keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Tab' || !current) return;
    const list = focusables(triggers.get(current)!);
    if (!list.length) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    if (!e.shiftKey && i === list.length - 1) {
      // Fin del panel: al siguiente enlace de la navbar.
      e.preventDefault();
      const next = navLinks[navLinks.indexOf(current) + 1];
      const back = current;
      close();
      (next ?? back).focus();
    } else if (e.shiftKey && i === 0) {
      e.preventDefault();
      current.focus();
    }
  });

  on(document, 'keydown', (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !current) return;
    const inside = sheet.contains(document.activeElement) || current === document.activeElement;
    close(inside);
  });

  on(document, 'focusin', (e: FocusEvent) => {
    if (current && !inZone(e.target)) close();
  });

  // ── Otros cierres ──
  on(window, 'scroll', () => {
    if (current && Math.abs(window.scrollY - scrollAtOpen) > 60) close();
  }, { passive: true });
  on(window, 'resize', () => {
    if (current && window.innerWidth < 1025) close();
  }, { passive: true });
  // El carrito lateral se abre al agregar: el panel le cede el lugar.
  on(window, 'cart:added', () => close());
  on(window, 'cart:changed', () => {
    if (current) renderDynamic(triggers.get(current)!);
  });

  // ── Carrito ──
  function addToCart(btn: HTMLButtonElement) {
    let items: { id: string; name: string; price: number; image: string | null }[] = [];
    try {
      items = JSON.parse(btn.dataset.mmAdd || '[]');
    } catch (_) {}
    const cart = (window as any).Cart;
    if (!cart || !items.length) return;
    for (const it of items) cart.addToCart({ id: it.id, name: it.name, price: it.price, image: it.image || '', qty: 1 });
  }

  // ── Datos de la cuenta ──
  let summary: NavSummary | null = null;
  let summaryState: 'idle' | 'loading' | 'done' = 'idle';
  const loggedIn = () => document.getElementById('userNavBtn')?.dataset.auth === 'true';

  function ensureSummary() {
    if (summaryState !== 'idle' || !loggedIn()) return;
    summaryState = 'loading';
    fetch('/api/account/nav-summary', { credentials: 'include', headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        summary = j && j.success ? (j.data as NavSummary) : null;
      })
      .catch(() => {
        summary = null;
      })
      .finally(() => {
        summaryState = 'done';
        if (current) renderDynamic(triggers.get(current)!);
      });
  }
  // El header verifica la sesión al cargar: cuando marca data-auth, se pide.
  const userBtn = document.getElementById('userNavBtn');
  if (userBtn) {
    const mo = new MutationObserver(() => ensureSummary());
    mo.observe(userBtn, { attributes: true, attributeFilter: ['data-auth'] });
    ac.signal.addEventListener('abort', () => mo.disconnect());
  }
  ensureSummary();

  // ── Contenido que arma el navegador ──
  function renderDynamic(panel: HTMLElement) {
    ensureSummary();
    if (panel.dataset.panel === '/tienda') renderPersonal(panel);
    if (panel.dataset.panel === '/suscripcion') renderSubscription(panel);
  }

  function renderPersonal(panel: HTMLElement) {
    const box = panel.querySelector<HTMLElement>('[data-mm-personal]');
    if (!box) return;
    const cart = (window as any).Cart;
    const local = {
      cartCount: cart?.countItems?.() ?? 0,
      cartSubtotal: cart?.subtotal?.() ?? 0,
      recentSearches: readRecentSearches(),
    };
    const signedIn = loggedIn();
    const blocks = personalBlocks(summary, local, signedIn ? 2 : 1);
    const hello = summary?.firstName ? `Hola, ${esc(summary.firstName)}` : 'Para usted';
    let html = `<p class="mm-eyebrow">${hello}</p>`;
    html += blocks.map((b) => renderBlock(b, local)).join('');
    if (!signedIn) {
      html += `
        <div class="mm-pblock">
          <p class="mm-pblock__title">Su cuenta</p>
          <p>Inicie sesión para ver aquí sus pedidos, su suscripción y sus favoritos.</p>
          <button type="button" class="mm-idea__add mm-login" data-mm-login>Iniciar sesión</button>
        </div>`;
    }
    box.innerHTML = html;
    box.querySelectorAll<HTMLElement>('[data-p]').forEach((el) => el.style.setProperty('--p', el.dataset.p!));
    box.querySelector('[data-mm-login]')?.addEventListener('click', () => {
      close();
      (window as any).AuthModal?.open('login');
    });
  }

  function renderBlock(b: PersonalBlock, local: { cartCount: number; cartSubtotal: number; recentSearches: string[] }) {
    const arrow = icon('arrow');
    if (b === 'order' && summary?.lastOrder) {
      const o = summary.lastOrder;
      const stage = orderStage(o.status);
      const label = ORDER_STATUS_LABEL[o.status] ?? o.status;
      const units = `${o.itemCount} ${o.itemCount === 1 ? 'producto' : 'productos'}`;
      return `
        <div class="mm-pblock">
          <p class="mm-pblock__title">Su pedido <small>${esc(o.reference)}</small></p>
          <div class="mm-order">
            ${o.firstItem?.image ? `<img src="${esc(o.firstItem.image)}" alt="" width="44" height="44">` : ''}
            <p><strong>${esc(label)}</strong><br>${units} · ${cop(o.totalCop)}</p>
          </div>
          ${stage >= 0 ? `<div class="mm-steps" aria-hidden="true">${[0, 1, 2, 3].map((i) => `<span class="${i <= stage ? 'is-on' : ''}"></span>`).join('')}</div>` : ''}
          <a class="mm-more" href="/cuenta" data-mm-link>Ver el pedido ${arrow}</a>
        </div>`;
    }
    if (b === 'cart') {
      const left = freeShippingLeft(local.cartSubtotal, freeShipping);
      const units = `${local.cartCount} ${local.cartCount === 1 ? 'producto' : 'productos'}`;
      return `
        <div class="mm-pblock">
          <p class="mm-pblock__title">En su carrito <small>${units}</small></p>
          <p>Subtotal <strong>${cop(local.cartSubtotal)}</strong></p>
          <div class="mm-meter" aria-hidden="true"><span data-p="${freeShippingProgress(local.cartSubtotal, freeShipping).toFixed(3)}"></span></div>
          <p>${left > 0 ? `Le faltan <strong>${cop(left)}</strong> para el envío gratis.` : 'Su pedido ya tiene envío gratis.'}</p>
          <a class="mm-more" href="/cart" data-mm-link>Ir al carrito ${arrow}</a>
        </div>`;
    }
    if (b === 'favorites' && summary?.favorites.length) {
      return `
        <div class="mm-pblock">
          <p class="mm-pblock__title">Sus favoritos</p>
          <ul class="mm-favs">
            ${summary.favorites.map((f) => `
              <li><a class="mm-fav" href="/producto/${encodeURIComponent(f.slug || f.id)}" data-mm-link>
                ${f.image ? `<img src="${esc(f.image)}" alt="" width="44" height="44">` : ''}
                <span>${esc(f.name)}</span><strong>${cop(f.price)}</strong>
              </a></li>`).join('')}
          </ul>
        </div>`;
    }
    if (b === 'recent') {
      return `
        <div class="mm-pblock">
          <p class="mm-pblock__title">Buscó hace poco</p>
          <div class="mm-chips">
            ${local.recentSearches.map((q) => `<a class="mm-chip" href="/buscar?q=${encodeURIComponent(q)}" data-mm-link>${esc(q)}</a>`).join('')}
          </div>
        </div>`;
    }
    return `
      <div class="mm-pblock mm-pblock--promo">
        ${icon('truck')}
        <div>
          <p class="mm-pblock__title">Envío gratis desde ${cop(freeShipping)}</p>
          <p>Envíos nacionales. Pague con ${esc(payText)}.</p>
          <a class="mm-more" href="/envios-devoluciones" data-mm-link>Cómo enviamos ${arrow}</a>
        </div>
      </div>`;
  }

  // ── Suscripción: calendario de pedidos ──
  const CAL_DAYS = 35;
  let frequency = 15;

  function renderSubscription(panel: HTMLElement) {
    const grid = panel.querySelector<HTMLElement>('[data-mm-cal-grid]');
    if (!grid) return;
    const mine = visibleSubscription(summary);
    const prices = panel.querySelector<HTMLElement>('[data-mm-subprices]');
    const mysub = panel.querySelector<HTMLElement>('[data-mm-mysub]');
    const seg = panel.querySelector<HTMLElement>('[data-mm-freq]');
    const title = panel.querySelector<HTMLElement>('[data-mm-cal-title]');

    const today = new Date();
    const todayDay = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    // La rejilla arranca el lunes de esta semana.
    const offset = (todayDay.getDay() + 6) % 7;
    const first = addDays(todayDay, -offset);

    if (!grid.querySelector('.mm-day')) {
      const frag = document.createDocumentFragment();
      for (let i = 0; i < CAL_DAYS; i++) {
        const date = addDays(first, i);
        const cell = document.createElement('span');
        cell.className = 'mm-day';
        if (i < offset) cell.classList.add('is-past');
        if (i === offset) cell.classList.add('is-today');
        // El día 1 lleva el mes, corto para que quepa en la celda: "1 ene".
        const label = date.getDate() === 1 ? `1 ${monthShort(date)}` : String(date.getDate());
        if (date.getDate() === 1) cell.classList.add('is-month');
        cell.innerHTML = `<i class="mm-day__bean"></i><span>${esc(label)}</span>`;
        frag.append(cell);
      }
      grid.append(frag);
    }

    const nextDate = mine ? parseDay(mine.nextBillingDate) : null;
    const plan = calendarPlan({
      subscribed: !!mine,
      paused: mine?.status === 'paused',
      startIdx: nextDate ? Math.round((nextDate.getTime() - first.getTime()) / 86400000) : null,
      freq: mine?.frequencyDays || frequency,
      todayIdx: offset,
      calDays: CAL_DAYS,
    });

    if (mine) {
      if (title) title.textContent = mine.status === 'paused' ? 'Su suscripción está en pausa' : 'Sus próximos pedidos';
      if (seg) seg.hidden = true;
      if (prices) prices.hidden = true;
      if (mysub) {
        mysub.hidden = false;
        const when =
          plan.kind === 'paused'
            ? 'En pausa'
            : plan.kind === 'unscheduled'
              ? 'Por programar'
              : plan.kind === 'processing'
                ? 'En proceso'
                : longDate(nextDate as Date);
        mysub.innerHTML = `
          <p class="mm-label">${mine.status === 'paused' ? 'Su suscripción' : 'Su próximo pedido'}</p>
          <p class="mm-mysub__date">${esc(when)}</p>
          <p>${esc(mine.productName)} · cada ${mine.frequencyDays} días · ${cop(mine.amountCop)}</p>
          <a class="mm-more" href="/cuenta" data-mm-link>Gestionar en Mi cuenta ${icon('arrow')}</a>`;
      }
    }
    paintOrders(grid, plan.kind === 'dates' ? plan.indices : []);

    const nextEl = panel.querySelector<HTMLElement>('[data-mm-cal-next]');
    if (!nextEl) return;
    const b = (x: string) => `<strong>${esc(x)}</strong>`;
    const list = (labels: string[]) =>
      labels.length > 1 ? `${labels.slice(0, -1).map(b).join(', ')} y ${b(labels[labels.length - 1])}` : b(labels[0]);
    const dates = plan.kind === 'dates' ? plan.indices.slice(0, 3).map((i) => addDays(first, i)) : [];
    const isToday = (d: Date) => d.getTime() === todayDay.getTime();
    switch (plan.kind) {
      case 'paused':
        nextEl.textContent = 'Mientras esté en pausa no se programan pedidos. La reanuda desde Mi cuenta.';
        break;
      case 'unscheduled':
        nextEl.textContent = 'Las fechas aparecen aquí cuando se programe su próximo pedido.';
        break;
      case 'processing':
        nextEl.textContent = 'Su próximo pedido está en proceso. Las fechas siguientes se fijan cuando se procese.';
        break;
      case 'later':
        nextEl.innerHTML = `Próximo pedido: ${b(longDate(nextDate as Date))}.`;
        break;
      default:
        // Como en /suscripcion: cada fecha es un cobro y un pedido nuevo.
        nextEl.innerHTML = mine
          ? `Próximos pedidos: ${list(dates.map((d) => (isToday(d) ? 'hoy' : shortDate(d))))}.`
          : `Si se suscribe hoy, sus pedidos serían ${list(dates.map((d) => (isToday(d) ? 'hoy' : `el ${shortDate(d)}`)))}. Cada fecha es un cobro y un pedido nuevo.`;
    }
  }

  function paintOrders(grid: HTMLElement, indices: number[]) {
    const marks = new Set(indices);
    let k = 0;
    grid.querySelectorAll<HTMLElement>('.mm-day').forEach((cell, i) => {
      const on = marks.has(i);
      // Los pedidos aparecen uno tras otro.
      cell.querySelector<HTMLElement>('.mm-day__bean')?.style.setProperty('transition-delay', `${on ? k++ * 70 : 0}ms`);
      cell.classList.toggle('is-order', on);
    });
  }

  function setFrequency(btn: HTMLButtonElement) {
    const f = Number(btn.dataset.freq);
    if (!f || f === frequency) return;
    frequency = f;
    btn.parentElement?.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'));
    const panel = btn.closest<HTMLElement>('.mm-panel');
    if (panel) renderSubscription(panel);
  }

  // ── Cambio de nivel en vivo y limpieza ──
  let destroyed = false;

  async function setTier(next: Tier) {
    if (destroyed || next === tier) return;
    if (next === 'basico') {
      destroy();
      return;
    }
    close();
    adapter.destroy();
    tier = next;
    const created = await createAdapter(next, ctx);
    // Se desmontó mientras se descargaba el adaptador nuevo.
    if (destroyed) {
      created.destroy();
      return;
    }
    adapter = created;
    root.dataset.tier = next;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    close();
    ac.abort();
    resizeObs.disconnect();
    adapter.destroy();
    clearIntent();
    clearClose();
    window.clearTimeout(linkTimer);
    triggers.forEach((_p, a) => {
      a.removeAttribute('aria-expanded');
      a.removeAttribute('aria-controls');
    });
    stack!.replaceChildren();
    root.classList.remove('is-ready', 'is-open', 'is-closing');
    delete root.dataset.tier;
    document.documentElement.classList.remove('mm-open');
  }

  return {
    setTier: (t) => void setTier(t),
    benchmark: (ms) => adapter.benchmark(ms),
    destroy,
  };
}
