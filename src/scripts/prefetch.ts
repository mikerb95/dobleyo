/**
 * Precarga de páginas para el ClientRouter del sitio público.
 *
 * El prefetch que trae Astro (`<link rel="prefetch">` al pasar el mouse) no
 * servía aquí: las páginas responden `max-age=0, must-revalidate` y al hacer
 * clic el router volvía a pedir la página, así que cada navegación eran dos
 * pedidos (dos ejecuciones de la función en las páginas SSR) sin ganar tiempo.
 * En pantallas táctiles, además, salía después del clic. Por eso está apagado
 * en `astro.config.mjs` (`prefetch: false`).
 *
 * Aquí la página se pide una sola vez: al dejar el mouse 80 ms sobre un enlace,
 * al enfocarlo con el teclado o al tocarlo. El HTML queda en memoria unos
 * segundos y el cargador del router (`astro:before-preparation`) lo usa en vez
 * de volver a pedirlo. Cada precarga sirve para una sola navegación: la
 * siguiente visita a la misma página vuelve a pedirla al servidor.
 */
import type { TransitionBeforePreparationEvent } from 'astro:transitions/client';

type Page = { html: string; type: string; redirected?: string };
type Entry = { at: number; page: Promise<Page | null> };

/** Cuánto vale una página precargada. Pasado esto se pide de nuevo. */
const FRESH_MS = 15_000;
const HOVER_DELAY_MS = 80;
const TOUCH_STILL_MS = 60;
const TOUCH_SLOP_PX = 10;
const MAX_ENTRIES = 6;
/** Rutas que no son del sitio público o que no deben pedirse sin clic. */
const SKIP = /^\/(admin|api|_astro|_image|_server-islands)(\/|$)/;

const cache = new Map<string, Entry>();
let hoverTimer = 0;

function keyOf(url: URL): string {
  return url.pathname + url.search;
}

function slowConnection(): boolean {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!conn && (!!conn.saveData || /2g/.test(conn.effectiveType ?? ''));
}

/** El enlace que vale la pena precargar, o null. */
function target(el: EventTarget | null): URL | null {
  const a = (el as Element | null)?.closest?.('a');
  if (!a || !a.href) return null;
  if (a.hasAttribute('download') || a.dataset.astroPrefetch === 'false' || a.hasAttribute('data-astro-reload')) return null;
  if (a.target && a.target !== '_self') return null;
  let url: URL;
  try {
    url = new URL(a.href, location.href);
  } catch {
    return null;
  }
  if (url.origin !== location.origin || SKIP.test(url.pathname)) return null;
  // Un ancla de la misma página no navega.
  if (url.pathname === location.pathname && url.search === location.search) return null;
  return url;
}

function load(url: URL, priority: RequestPriority): void {
  if (!navigator.onLine) return;
  const key = keyOf(url);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return;
  const page = fetch(url.href, { priority, credentials: 'same-origin' })
    .then(async (res): Promise<Page | null> => {
      const type = (res.headers.get('content-type') ?? '').split(';', 1)[0].trim();
      if (type !== 'text/html' && type !== 'application/xhtml+xml') return null;
      return { html: await res.text(), type, redirected: res.redirected ? res.url : undefined };
    })
    .catch(() => null);
  cache.set(key, { at: Date.now(), page });
  // Solo unas pocas en memoria: las más viejas se sueltan.
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value as string);
}

/** Toma la precarga de una URL (una sola vez) si sigue fresca. */
function take(url: URL): Promise<Page | null> | null {
  const key = keyOf(url);
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  return Date.now() - hit.at < FRESH_MS ? hit.page : null;
}

/** Igual que el router: el CSS nuevo debe estar cargado antes del cambio. */
function preloadStyles(doc: Document, signal: AbortSignal): Promise<unknown> {
  const pending: Promise<unknown>[] = [];
  for (const el of doc.querySelectorAll<HTMLLinkElement>('head link[rel=stylesheet]')) {
    const href = el.getAttribute('href');
    if (!href) continue;
    const persist = el.getAttribute('data-astro-transition-persist');
    const already = document.querySelector(
      persist
        ? `[data-astro-transition-persist="${CSS.escape(persist)}"], link[rel=stylesheet][href="${CSS.escape(href)}"]`
        : `link[rel=stylesheet][href="${CSS.escape(href)}"]`
    );
    if (already) continue;
    const link = document.createElement('link');
    link.rel = 'preload';
    link.as = 'style';
    link.href = href;
    pending.push(
      new Promise((resolve) => {
        link.addEventListener('load', resolve);
        link.addEventListener('error', resolve);
        document.head.append(link);
      })
    );
  }
  return pending.length && !signal.aborted ? Promise.all(pending) : Promise.resolve();
}

function onPreparation(e: Event): void {
  const ev = e as TransitionBeforePreparationEvent;
  // La navegación ya arrancó: una espera de hover pendiente sería un pedido de más.
  window.clearTimeout(hoverTimer);
  if (ev.formData) return;
  const pending = take(ev.to);
  if (!pending) return;
  const original = ev.loader;
  ev.loader = async () => {
    const page = await pending;
    if (!page || ev.signal.aborted) return original();
    if (page.redirected) {
      const to = new URL(page.redirected);
      if (to.origin !== ev.to.origin) return original();
      to.hash = ev.to.hash;
      ev.to = to;
    }
    const doc = new DOMParser().parseFromString(page.html, page.type as DOMParserSupportedType);
    // El parser devuelve el contenido de <noscript> como marcado: el router lo quita.
    doc.querySelectorAll('noscript').forEach((n) => n.remove());
    // Página sin ClientRouter: navegación completa, como hace el router.
    if (!doc.querySelector('[name="astro-view-transitions-enabled"]')) {
      ev.preventDefault();
      return;
    }
    ev.newDocument = doc;
    await preloadStyles(doc, ev.signal);
  };
}

function start(): void {
  const w = window as Window & { __dyPrefetch?: boolean };
  if (w.__dyPrefetch) return;
  w.__dyPrefetch = true;

  document.addEventListener('astro:before-preparation', onPreparation);

  // Mouse y teclado: tras 80 ms sobre el enlace o con el foco en él. Pasar de
  // largo (o recorrer enlaces con Tab) no pide nada.
  const soon = (el: EventTarget | null) => {
    window.clearTimeout(hoverTimer);
    if (slowConnection()) return;
    const url = target(el);
    if (url) hoverTimer = window.setTimeout(() => load(url, 'low'), HOVER_DELAY_MS);
  };
  const cancel = (el: EventTarget | null) => {
    if (target(el)) window.clearTimeout(hoverTimer);
  };
  document.addEventListener('pointerover', (e) => e.pointerType === 'mouse' && soon(e.target), { passive: true });
  document.addEventListener('pointerout', (e) => e.pointerType === 'mouse' && cancel(e.target), { passive: true });
  document.addEventListener('focusin', (e) => soon(e.target));
  document.addEventListener('focusout', (e) => cancel(e.target));
  // Toque: el clic llega unos 100 ms después del primer contacto. Si el dedo
  // sigue quieto 60 ms (o se levanta antes) es un toque y se pide la página;
  // si se desliza es scroll o un carrusel y no se pide nada. También con
  // conexión lenta: un toque casi siempre termina en navegación.
  let touch: { url: URL; x: number; y: number; timer: number } | null = null;
  const fire = () => {
    if (!touch) return;
    window.clearTimeout(touch.timer);
    load(touch.url, 'high');
    touch = null;
  };
  const drop = () => {
    if (touch) window.clearTimeout(touch.timer);
    touch = null;
  };
  document.addEventListener(
    'touchstart',
    (e) => {
      drop();
      const url = target(e.target);
      const t = e.touches[0];
      if (!url || !t || e.touches.length > 1) return;
      touch = { url, x: t.clientX, y: t.clientY, timer: window.setTimeout(fire, TOUCH_STILL_MS) };
    },
    { passive: true, capture: true }
  );
  document.addEventListener(
    'touchmove',
    (e) => {
      const t = e.touches[0];
      if (touch && t && Math.hypot(t.clientX - touch.x, t.clientY - touch.y) > TOUCH_SLOP_PX) drop();
    },
    { passive: true, capture: true }
  );
  document.addEventListener('touchend', fire, { passive: true, capture: true });
  document.addEventListener('touchcancel', drop, { passive: true, capture: true });
}

start();
