/** Solicitud de enlace para restablecer contraseña (ES y EN). Externalizado por CSP estricta. */
function initForgotPassword() {
  const form = document.getElementById("forgotForm");
  if (!form || form.dataset.jsInit) return;
  form.dataset.jsInit = "1";

  // En inglés los textos son propios: los mensajes del servidor vienen en español.
  const en = document.documentElement.lang === "en";
  const T = en
    ? {
        badEmail: "Enter a valid email address.",
        sending: "Sending...",
        sent: (email) => `If ${email} has an account, the link will arrive in a few minutes. Please check your spam folder too.`,
        failed: "We couldn't process the request. Please try again.",
        network: "Connection error. Please try again.",
        submit: "Send link",
      }
    : {
        badEmail: "Ingrese un correo electrónico válido.",
        sending: "Enviando...",
        sent: (email) => `Si ${email} tiene una cuenta, en unos minutos recibirá el enlace. Revise también la carpeta de spam.`,
        failed: "No pudimos procesar la solicitud. Intente de nuevo.",
        network: "Error de conexión. Intente de nuevo.",
        submit: "Enviar enlace",
      };

  const status = document.getElementById("forgotStatus");
  const button = form.querySelector('button[type="submit"]');

  function setStatus(message, tone) {
    status.textContent = message;
    status.dataset.tone = tone;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const email = form.email.value.trim();
    if (!form.email.checkValidity() || !email) {
      setStatus(T.badEmail, "error");
      form.email.focus();
      return;
    }

    button.disabled = true;
    button.textContent = T.sending;
    setStatus("", "");

    try {
      const res = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // lang: el correo sale en el idioma de esta página.
        body: JSON.stringify({ email, lang: en ? "en" : "es" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setStatus(T.sent(email), "success");
        form.reset();
      } else {
        setStatus(en ? T.failed : data.error || T.failed, "error");
      }
    } catch {
      setStatus(T.network, "error");
    } finally {
      button.disabled = false;
      button.textContent = T.submit;
    }
  });
}

initForgotPassword();
document.addEventListener("astro:page-load", initForgotPassword);
