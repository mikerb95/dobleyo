/**
 * Baja del boletín (ES: /desuscribirse, EN: en.dobleyo.cafe/unsubscribe).
 * La página es estática: aquí se lee el ?token= del enlace del correo y se da de
 * baja con un clic. Sin token, o si ya no sirve, se pide el correo.
 * Externalizado por CSP estricta (sin 'unsafe-inline').
 */
function initDesuscribirse() {
  const form = document.getElementById("unsub-form");
  if (!form || form.dataset.jsInit) return;
  form.dataset.jsInit = "1";

  // En inglés los textos son propios: los mensajes del servidor vienen en español.
  const en = document.documentElement.lang === "en";
  const T = en
    ? {
        working: "Processing your request...",
        invalidTitle: "This link no longer works",
        invalidText: "It was already used or is incomplete. If you still receive the newsletter, enter your email.",
        busy: "Processing...",
        submit: "Unsubscribe me",
        badEmail: "Enter a valid email address.",
        notFound: "We couldn't find that email on our list.",
        network: "Connection error. Please try again.",
      }
    : {
        working: "Procesando su solicitud...",
        invalidTitle: "Este enlace ya no sirve",
        invalidText: "Ya se usó o está incompleto. Si todavía le llega el boletín, ingrese su correo.",
        busy: "Procesando...",
        submit: "Darme de baja",
        badEmail: "Ingrese un correo electrónico válido.",
        notFound: "No encontramos ese correo en nuestra lista.",
        network: "Error de conexión. Por favor inténtelo de nuevo.",
      };

  const ask = document.getElementById("unsubAsk");
  const done = document.getElementById("unsubDone");
  const title = document.getElementById("unsubTitle");
  const intro = document.getElementById("unsubIntro");
  const feedback = document.getElementById("form-feedback");
  const input = form.elements.namedItem("email");
  const btn = form.querySelector("button");

  function setFeedback(message, tone) {
    feedback.textContent = message;
    if (tone) feedback.dataset.tone = tone;
    else delete feedback.dataset.tone;
  }

  function showDone() {
    ask.hidden = true;
    done.hidden = false;
  }

  async function unsubscribe(param, value) {
    const res = await fetch(`/api/emails/newsletter/unsubscribe?${param}=${encodeURIComponent(value)}`);
    const data = await res.json().catch(() => ({}));
    return res.ok && data.success;
  }

  // Enlace del correo: baja con un clic. El token sale de la barra de direcciones.
  const token = new URLSearchParams(window.location.search).get("token");
  if (token) {
    window.history.replaceState(null, "", window.location.pathname);
    form.hidden = true;
    intro.textContent = T.working;
    unsubscribe("token", token)
      .then((ok) => {
        if (ok) return showDone();
        title.textContent = T.invalidTitle;
        intro.textContent = T.invalidText;
        form.hidden = false;
      })
      .catch(() => {
        intro.textContent = T.network;
        form.hidden = false;
      });
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = input.value.trim();
    if (!email || !input.checkValidity()) {
      setFeedback(T.badEmail, "error");
      input.focus();
      return;
    }

    btn.disabled = true;
    btn.textContent = T.busy;
    setFeedback("", "");

    try {
      if (await unsubscribe("email", email)) {
        showDone();
        return;
      }
      setFeedback(T.notFound, "error");
    } catch {
      setFeedback(T.network, "error");
    }
    btn.disabled = false;
    btn.textContent = T.submit;
  });
}

initDesuscribirse();
document.addEventListener("astro:page-load", initDesuscribirse);
