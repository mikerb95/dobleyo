/**
 * Compra desde la card de producto (src/components/ProductCard.astro).
 *
 * "Agregar" pone una unidad en el carrito (window.Cart, que abre el drawer
 * con `cart:added`), la foto vuela hasta su renglón del drawer y la card pasa
 * a mostrar el selector de cantidad. Las
 * cantidades salen siempre del carrito guardado: si se cambian desde el
 * drawer, otra pestaña o la ficha, las cards se ponen al día con `cart:changed`.
 *
 * Delegación en `document` registrada una sola vez: sirve para todas las
 * páginas que usen la card, también tras navegar con el ClientRouter.
 */

type CartItem = { id: string; qty?: number };
type CartApi = {
  getCart(): CartItem[];
  addToCart(item: { id: string; name: string; price: number; image: string; qty: number }): void;
  updateQty(id: string, qty: number): void;
  removeFromCart(id: string): void;
};

const cart = (): CartApi | undefined => (window as unknown as { Cart?: CartApi }).Cart;
const qtyOf = (id: string) => Number(cart()?.getCart().find((p) => p.id === id)?.qty ?? 0);

function paint(card: HTMLElement, qty: number): void {
  const buy = card.querySelector<HTMLElement>('.pcard__buy');
  if (!buy) return;
  const add = buy.querySelector<HTMLButtonElement>('[data-pc-add]');
  const stepper = buy.querySelector<HTMLElement>('.pcard__stepper');
  const out = buy.querySelector<HTMLOutputElement>('.pcard__qty');
  const less = buy.querySelector<HTMLButtonElement>('[data-pc-step="-1"]');
  const more = buy.querySelector<HTMLButtonElement>('[data-pc-step="1"]');
  if (!add || !stepper || !out || !less || !more) return;

  const prev = Number(buy.dataset.qty ?? 0);
  const inCart = qty > 0;
  const max = Number(card.dataset.max) || 99;
  buy.dataset.state = inCart ? 'in' : 'idle';
  buy.dataset.qty = String(qty);
  add.inert = inCart;
  stepper.inert = !inCart;
  more.disabled = qty >= max;
  less.setAttribute('aria-label', qty === 1 ? less.dataset.labelRemove ?? '' : less.dataset.labelLess ?? '');

  const span = out.firstElementChild as HTMLElement | null;
  if (span && span.textContent !== String(Math.max(qty, 1))) {
    span.textContent = String(Math.max(qty, 1));
    // Reinicia la animación del número en la dirección del cambio
    if (prev > 0 && inCart) {
      out.dataset.dir = qty > prev ? 'up' : 'down';
      const fresh = span.cloneNode(true);
      span.replaceWith(fresh);
    }
  }
}

function syncAll(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>('[data-pcard]').forEach((card) => paint(card, qtyOf(card.dataset.id ?? '')));
}

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

type Spot = { el: HTMLElement; rect: DOMRect; radius: number; thumb: boolean };

/**
 * Dónde aterriza la foto: la miniatura de su renglón en el drawer, que
 * `cart:added` ya abrió y pintó, o, si no hay drawer, el ícono del carrito
 * del header (solo si está en pantalla).
 */
function landingSpot(id: string): Spot | null {
  const drawer = document.getElementById('cartDrawer');
  const panel = drawer?.querySelector<HTMLElement>('.cart-drawer__panel');
  const body = document.getElementById('cartDrawerBody');
  if (drawer?.classList.contains('cart-drawer--open') && panel && body) {
    const item = body.querySelector<HTMLElement>(`.cart-drawer__item[data-id="${CSS.escape(id)}"]`);
    const img = item?.querySelector<HTMLElement>('.cart-drawer__item-img');
    if (item && img) {
      // El renglón nuevo va al final: con una lista larga se baja hasta él
      const over = item.getBoundingClientRect().bottom - body.getBoundingClientRect().bottom;
      if (over > 0) body.scrollTop += over + 16;
      // El panel apenas empieza a entrar: se descuenta lo que le falta por moverse
      const shift = new DOMMatrixReadOnly(getComputedStyle(panel).transform).m41;
      const r = img.getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(img).borderTopLeftRadius) || 8;
      return { el: img, rect: new DOMRect(r.left - shift, r.top, r.width, r.height), radius, thumb: true };
    }
  }
  const icon = document.querySelector<HTMLElement>('#cartPreviewWrap .icon-btn');
  const r = icon?.getBoundingClientRect();
  if (icon && r && r.width && r.bottom > 0 && r.top < innerHeight) {
    return { el: icon, rect: r, radius: r.width / 2, thumb: false };
  }
  return null;
}

/** La foto de la card hace un arco hasta el carrito y se encoge al llegar. */
function flyToCart(card: HTMLElement, from: DOMRect, id: string): void {
  if (reducedMotion() || !from.width || typeof Element.prototype.animate !== 'function') return;
  const img = card.querySelector<HTMLImageElement>('.pcard__img');
  const spot = img ? landingSpot(id) : null;
  if (!img || !spot) return;
  const { el, rect: to, radius, thumb } = spot;

  // Imagen nueva y no un clon: el clon heredaría el nombre de la View Transition
  const fly = document.createElement('img');
  fly.src = img.currentSrc || img.src;
  fly.alt = '';
  fly.className = 'pcard-fly';
  fly.setAttribute('aria-hidden', 'true');
  Object.assign(fly.style, {
    left: `${from.left}px`,
    top: `${from.top}px`,
    width: `${from.width}px`,
    height: `${from.height}px`,
  });
  document.body.append(fly);

  // Curva cuadrática: el punto de control queda por encima de los dos extremos
  const s = to.width / from.width;
  const x0 = from.left + from.width / 2;
  const y0 = from.top + from.height / 2;
  const x2 = to.left + to.width / 2;
  const y2 = to.top + to.height / 2;
  const lift = Math.min(180, Math.max(60, Math.hypot(x2 - x0, y2 - y0) * 0.25));
  const x1 = (x0 + x2) / 2;
  const y1 = Math.max(24, Math.min(y0, y2) - lift);

  const N = 16;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const u = 1 - t;
    const x = u * u * x0 + 2 * u * t * x1 + t * t * x2;
    const y = u * u * y0 + 2 * u * t * y1 + t * t * y2;
    // Se levanta un poco al despegar y se encoge antes de llegar
    const pop = 1 + 0.06 * Math.sin(Math.PI * Math.min(1, t / 0.3));
    const sc = lerp(1, s, 1 - u * u) * pop;
    frames.push({
      transform: `translate(${x - x0}px, ${y - y0}px) rotate(${-9 * Math.sin(Math.PI * t)}deg) scale(${sc})`,
      // El radio se escala con la foto: se compensa para que se vea constante
      borderRadius: `${lerp(14, radius, t) / sc}px`,
      opacity: thumb || t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25,
    });
  }

  if (thumb) el.style.opacity = '0';
  const done = () => {
    fly.remove();
    el.style.removeProperty('opacity');
    // Si el drawer se repintó durante el vuelo, el renglón es otro
    const land = thumb
      ? document.querySelector<HTMLElement>(`.cart-drawer__item[data-id="${CSS.escape(id)}"] .cart-drawer__item-img`)
      : el;
    land?.animate(
      [{ transform: 'scale(1.16)' }, { transform: 'scale(1)' }],
      { duration: 420, easing: 'cubic-bezier(.3, 1.6, .5, 1)' },
    );
  };
  fly.animate(frames, { duration: 780, easing: 'cubic-bezier(.45, 0, .2, 1)', fill: 'forwards' })
    .finished.then(done, done);
}

function onClick(e: MouseEvent): void {
  const target = e.target as HTMLElement | null;
  const add = target?.closest<HTMLButtonElement>('[data-pc-add]');
  const step = target?.closest<HTMLButtonElement>('[data-pc-step]');
  const card = (add ?? step)?.closest<HTMLElement>('[data-pcard]');
  const api = cart();
  if (!card || !api) return;
  const id = card.dataset.id ?? '';

  if (add) {
    // El foco pasa al "+" antes de que el drawer lo guarde: al cerrarlo vuelve
    // ahí y no a un botón que ya no se ve.
    const more = card.querySelector<HTMLButtonElement>('[data-pc-step="1"]');
    const stepper = card.querySelector<HTMLElement>('.pcard__stepper');
    if (stepper) stepper.inert = false;
    // Con mouse (detail > 0) sin anillo de foco; con teclado, con anillo
    more?.focus({ preventScroll: true, focusVisible: e.detail === 0 } as FocusOptions);
    // La posición de la foto se toma antes: al agregar, el drawer se abre
    const from = card.querySelector<HTMLElement>('.pcard__media')?.getBoundingClientRect();
    api.addToCart({
      id,
      name: card.dataset.name ?? '',
      price: Number(card.dataset.price ?? 0),
      image: card.dataset.image ?? '',
      qty: 1,
    });
    if (from) flyToCart(card, from, id);
    return;
  }

  if (step) {
    const next = qtyOf(id) + Number(step.dataset.pcStep);
    const max = Number(card.dataset.max) || 99;
    if (next <= 0) {
      api.removeFromCart(id);
      card.querySelector<HTMLButtonElement>('[data-pc-add]')?.focus({ preventScroll: true, focusVisible: e.detail === 0 } as FocusOptions);
    } else {
      api.updateQty(id, Math.min(next, max));
    }
  }
}

const w = window as unknown as { __pcardBound?: boolean };
if (!w.__pcardBound) {
  w.__pcardBound = true;
  document.addEventListener('click', onClick);
  window.addEventListener('cart:changed', () => syncAll());
  // Otra pestaña cambió el carrito
  window.addEventListener('storage', (e) => {
    if (e.key === 'dbyo-cart') syncAll();
  });
  document.addEventListener('astro:page-load', () => syncAll());
}
syncAll();
