/** Formulario de nueva contraseña con el token del correo (ES y EN). Externalizado por CSP estricta. */
function initResetPassword() {
  const form = document.getElementById("resetForm");
  if (!form || form.dataset.jsInit) return;
  form.dataset.jsInit = "1";

  // En inglés los textos son propios: los mensajes del servidor vienen en español.
  const en = document.documentElement.lang === "en";
  const T = en
    ? {
        noToken: "This link is incomplete. Request a new one to continue.",
        short: "The password must be at least 8 characters long.",
        mismatch: "The passwords don't match.",
        saving: "Saving...",
        done: "Password updated. You can now sign in.",
        signIn: "Sign in",
        failed: "This link is invalid or has expired. Request a new one.",
        network: "Connection error. Please try again.",
        submit: "Save password",
      }
    : {
        noToken: "Este enlace está incompleto. Solicite uno nuevo para continuar.",
        short: "La contraseña debe tener al menos 8 caracteres.",
        mismatch: "Las contraseñas no coinciden.",
        saving: "Guardando...",
        done: "Contraseña actualizada. Ya puede iniciar sesión.",
        signIn: "Iniciar sesión",
        failed: "No se pudo actualizar la contraseña.",
        network: "Error de conexión. Intente de nuevo.",
        submit: "Guardar contraseña",
      };

  const status = document.getElementById("resetStatus");
  const links = document.getElementById("resetLinks");
  const button = form.querySelector('button[type="submit"]');
  const token = new URLSearchParams(window.location.search).get("token");

  function setStatus(message, tone) {
    status.textContent = message;
    status.dataset.tone = tone;
  }

  if (!token) {
    setStatus(T.noToken, "error");
    button.disabled = true;
    return;
  }

  // Sacar el token de la barra de direcciones (y del historial) una vez leído.
  window.history.replaceState(null, "", window.location.pathname);

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const password = form.password.value;
    const confirm = form.confirm.value;

    if (password.length < 8) {
      setStatus(T.short, "error");
      form.password.focus();
      return;
    }
    if (password !== confirm) {
      setStatus(T.mismatch, "error");
      form.confirm.focus();
      return;
    }

    button.disabled = true;
    button.textContent = T.saving;
    setStatus("", "");

    try {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // lang: el aviso de contraseña cambiada sale en el idioma de esta página.
        body: JSON.stringify({ token, password, lang: en ? "en" : "es" }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.success) {
        form.hidden = true;
        links.innerHTML = `<a href="/login">${T.signIn}</a>`;
        setStatus(en ? T.done : data.message || T.done, "success");
        // El mensaje vive dentro del formulario oculto: moverlo antes de los enlaces.
        links.before(status);
      } else {
        const message = en
          ? T.failed
          : data.error || (data.errors && data.errors[0] && data.errors[0].msg) || T.failed;
        setStatus(message, "error");
        button.disabled = false;
        button.textContent = T.submit;
      }
    } catch {
      setStatus(T.network, "error");
      button.disabled = false;
      button.textContent = T.submit;
    }
  });
}

initResetPassword();
document.addEventListener("astro:page-load", initResetPassword);
