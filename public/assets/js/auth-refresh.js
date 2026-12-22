/**
 * Renovación automática del access token via HttpOnly cookie.
 * El refresh_token viaja en cookie: no se almacena nada en localStorage.
 *
 * - Access token: 15 min
 * - Refresh token: 7 días
 * - Intervalo de renovación: 12 min, y al volver a la pestaña si pasó un buen
 *   rato (el temporizador se pausa con el equipo dormido o el celular bloqueado).
 * - Una sola renovación a la vez, también entre pestañas (Web Locks): el
 *   servidor rota el refresh token y, si le llega uno que otra pestaña acaba de
 *   rotar, responde 403 y borra las cookies, lo que cerraba la sesión.
 * - Con el atributo data-session-fetch en la etiqueta <script> (panel admin),
 *   una llamada a /api/ que responde 401 renueva la sesión y se repite una vez.
 *   Por eso en el panel este script va en el <head>: tiene que correr antes que
 *   los scripts de cada página.
 */

(function initAutoRefresh() {
  if (window.authRefresh) return;

  const REFRESH_INTERVAL = 12 * 60 * 1000;
  // Al volver a la pestaña se renueva si la última renovación pasó de 10 min.
  const STALE_AFTER = 10 * 60 * 1000;
  const LOCK_NAME = 'dy-auth-refresh';
  const SKIP_PATHS = /^\/api\/auth\/(refresh|login|logout|github)/;

  const PROTECTED_PREFIXES = ['/app', '/admin', '/cuenta'];
  const script = document.currentScript;
  const interceptsFetch = !!(script && script.hasAttribute('data-session-fetch'));
  const nativeFetch = window.fetch.bind(window);

  let refreshTimer = null;
  let stopped = false;
  let inflight = null;
  let lastRefresh = Date.now();

  function isProtectedPage() {
    return PROTECTED_PREFIXES.some(p => window.location.pathname.startsWith(p));
  }

  async function callRefresh(redirectOnFail) {
    try {
      const response = await nativeFetch('/api/auth/refresh', {
        method: 'POST',
        credentials: 'include',
      });

      if (response.ok) {
        lastRefresh = Date.now();
        return true;
      }

      if (response.status === 401 || response.status === 403) {
        stopAutoRefresh();
        if (redirectOnFail && isProtectedPage()) {
          const path = window.location.pathname + window.location.search;
          const loginPage = path.startsWith('/admin') ? '/admin/login' : '/login';
          window.location.href = loginPage + '?redirect=' + encodeURIComponent(path);
        }
      }

      return false;
    } catch {
      return false;
    }
  }

  /**
   * Renueva la sesión. Resuelve true si quedó vigente.
   * { redirect: false } no lleva al ingreso cuando la sesión venció (las apps
   * del celular muestran su propio aviso y no pierden lo que se iba llenando).
   */
  function refreshAccessToken(options) {
    const redirectOnFail = !options || options.redirect !== false;
    if (!inflight) {
      const run = () => callRefresh(redirectOnFail);
      // La pestaña que espera el candado sale con la cookie que dejó la anterior.
      const pending = navigator.locks && navigator.locks.request
        ? navigator.locks.request(LOCK_NAME, run)
        : run();
      inflight = Promise.resolve(pending).finally(() => { inflight = null; });
    }
    return inflight;
  }

  function startAutoRefresh() {
    stopped = false;
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(() => refreshAccessToken(), REFRESH_INTERVAL);
  }

  function stopAutoRefresh() {
    stopped = true;
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function apiPath(input) {
    try {
      const raw = typeof input === 'string' ? input : (input instanceof URL ? input.href : input && input.url);
      if (!raw) return null;
      const url = new URL(raw, window.location.href);
      if (url.origin !== window.location.origin || !url.pathname.startsWith('/api/')) return null;
      return url.pathname;
    } catch {
      return null;
    }
  }

  if (interceptsFetch) {
    window.fetch = async function sessionFetch(input, init) {
      const path = apiPath(input);
      if (!path || SKIP_PATHS.test(path)) return nativeFetch(input, init);
      // Un Request con cuerpo se lee una sola vez: se guarda una copia para repetirlo.
      const retryInput = input instanceof Request ? input.clone() : input;
      const response = await nativeFetch(input, init);
      if (response.status !== 401) return response;
      const ok = await refreshAccessToken();
      return ok ? nativeFetch(retryInput, init) : response;
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (stopped || document.visibilityState !== 'visible') return;
    if (Date.now() - lastRefresh >= STALE_AFTER) refreshAccessToken();
  });

  // Arrancar siempre: si no hay sesión activa, el primer refresh retorna 401
  // y se detiene sin redirigir (salvo que sea página protegida).
  startAutoRefresh();

  window.authRefresh = {
    start: startAutoRefresh,
    stop: stopAutoRefresh,
    refresh: refreshAccessToken,
    interceptsFetch,
  };
  window.addEventListener('beforeunload', stopAutoRefresh);
  // Página restaurada desde la caché de "atrás": beforeunload la dejó detenida.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) startAutoRefresh();
  });
})();
