/**
 * Scripts de la homepage: newsletter del bloque + botones de compra de la vitrina y el estante de cacao.
 * Externalizado (servido desde 'self') para cumplir la CSP estricta sin 'unsafe-inline'.
 */

// Newsletter (formulario de la home)
function initHomeNewsletter() {
  const form = document.getElementById("homeNewsletterForm");
  const msgEl = document.getElementById("homeNlMsg");
  if (!form || form.dataset.jsInit) return;
  form.dataset.jsInit = "1";
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = document.getElementById("homeNlEmail").value.trim();
    if (!email) return;
    const btn = form.querySelector("button");
    btn.disabled = true;
    btn.textContent = "Enviando…";
    try {
      const res = await fetch("/api/emails/newsletter", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (msgEl) {
        msgEl.textContent = data.message ?? "¡Suscrito! Revise su correo.";
        msgEl.className = res.ok ? "newsletter-msg success" : "newsletter-msg error";
        msgEl.style.display = "block";
      }
      if (res.ok) form.reset();
    } catch {
      if (msgEl) {
        msgEl.textContent = "Error de conexión. Inténtelo de nuevo.";
        msgEl.style.display = "block";
      }
    } finally {
      btn.disabled = false;
      btn.textContent = "Suscribirse";
    }
  });
}

// Botones de compra de la portada (vitrina de cafés y estante de cacao) → carrito
function initHomeShowcase() {
  document.querySelectorAll("[data-shop-grid]").forEach((grid) => {
    if (grid.dataset.jsInit) return;
    grid.dataset.jsInit = "1";
    grid.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-add]");
      if (!btn || btn.disabled) return;
      const { id, name, price, image } = btn.dataset;
      if (!(id && name && price && image && window.Cart)) return;
      window.Cart.addToCart({
        id,
        name,
        price: parseInt(price, 10),
        image,
        qty: 1,
      });
      // Confirmación breve: color y, si el botón tiene texto, "Agregado"
      const label = btn.querySelector("[data-add-label]");
      const original = label ? label.textContent : null;
      if (label) label.textContent = label.dataset.added || original;
      btn.classList.add("is-added");
      clearTimeout(btn._addedTimer);
      btn._addedTimer = setTimeout(() => {
        btn.classList.remove("is-added");
        if (label) label.textContent = original;
      }, 1400);
    });
  });
}

function initHome() {
  initHomeNewsletter();
  initHomeShowcase();
}

initHome();
document.addEventListener("astro:page-load", initHome);
