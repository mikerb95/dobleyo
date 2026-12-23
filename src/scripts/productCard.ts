/**
 * Compra desde la card de producto (src/components/ProductCard.astro).
 *
 * "Agregar" pone una unidad en el carrito (window.Cart, que abre el drawer
 * con `cart:added`) y la card pasa a mostrar el selector de cantidad. Las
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
    api.addToCart({
      id,
      name: card.dataset.name ?? '',
      price: Number(card.dataset.price ?? 0),
      image: card.dataset.image ?? '',
      qty: 1,
    });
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
