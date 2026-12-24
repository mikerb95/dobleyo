/** Verificación de correo (ES: /verify-email, EN: en.dobleyo.cafe/verify-email). Externalizado por CSP estricta. */
function initVerifyEmail() {
  const loadingState = document.getElementById("loadingState");
  if (!loadingState || loadingState.dataset.jsInit) return;
  loadingState.dataset.jsInit = "1";

  // En inglés los textos son propios: los mensajes del servidor vienen en español.
  const en = document.documentElement.lang === "en";
  const lang = en ? "en" : "es";
  const T = en
    ? {
        noToken: "This link is incomplete. Request a new one below.",
        failed: "This verification link is invalid or has expired.",
        network: "Connection error. Please try again.",
        badEmail: "Enter a valid email address.",
        resent: "If the account exists and is not verified yet, a new link will arrive in a few minutes.",
        resendFail: "We couldn't send the link. Please try again later.",
      }
    : {
        noToken: "No se proporcionó un token de verificación.",
        failed: "Error al verificar la cuenta.",
        network: "Error de conexión. Por favor inténtelo nuevamente.",
        badEmail: "Ingrese un correo electrónico válido.",
        resent: "Si la cuenta existe y aún no está verificada, le llegará un enlace nuevo en unos minutos.",
        resendFail: "No pudimos enviar el enlace. Intente más tarde.",
      };

  const urlParams = new URLSearchParams(window.location.search);
  const token = urlParams.get("token");

  const successState = document.getElementById("successState");
  const errorState = document.getElementById("errorState");
  const errorMessage = document.getElementById("errorMessage");

  async function verifyEmail() {
    if (!token) {
      showError(T.noToken);
      return;
    }

    try {
      // lang: la bienvenida sale en el idioma de la página donde se confirmó.
      const response = await fetch(`/api/auth/verify?token=${encodeURIComponent(token)}&lang=${lang}`);
      const data = await response.json().catch(() => ({}));

      if (response.ok) {
        showSuccess();
      } else {
        showError(en ? T.failed : data.error || T.failed);
      }
    } catch (error) {
      console.error("Error:", error);
      showError(T.network);
    }
  }

  function showSuccess() {
    if (loadingState) loadingState.style.display = "none";
    if (errorState) errorState.style.display = "none";
    if (successState) successState.style.display = "block";
  }

  function showError(message) {
    if (loadingState) loadingState.style.display = "none";
    if (successState) successState.style.display = "none";
    if (errorState) errorState.style.display = "block";
    if (errorMessage) errorMessage.textContent = message;
  }

  verifyEmail();

  const resendForm = document.getElementById("resendForm");
  const resendStatus = document.getElementById("resendStatus");
  resendForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const input = resendForm.email;
    const email = input.value.trim();
    if (!email || !input.checkValidity()) {
      resendStatus.textContent = T.badEmail;
      resendStatus.dataset.tone = "error";
      return;
    }
    const button = resendForm.querySelector("button");
    button.disabled = true;
    try {
      const res = await fetch("/api/auth/resend-verification", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, lang }),
      });
      const data = await res.json().catch(() => ({}));
      resendStatus.textContent = res.ok ? T.resent : (en ? T.resendFail : data.error || T.resendFail);
      resendStatus.dataset.tone = res.ok ? "success" : "error";
    } catch {
      resendStatus.textContent = T.network;
      resendStatus.dataset.tone = "error";
    } finally {
      button.disabled = false;
    }
  });
}

initVerifyEmail();
document.addEventListener("astro:page-load", initVerifyEmail);
