// Service worker de la app de ingreso de productos (/admin/ingreso).
//
// Solo hace dos cosas: permite instalar la app en el celular y, si se abre
// sin conexión, muestra un aviso claro en vez del error del navegador. No
// guarda datos ni respuestas de la API: todo registro va directo al servidor.

const OFFLINE_HTML = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Sin conexión</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font:17px/1.5 system-ui,sans-serif;
background:#f4f3f0;color:#1a1410;padding:24px;text-align:center}h1{font-size:22px;margin:0 0 8px}
button{margin-top:20px;font:inherit;padding:14px 24px;border:0;border-radius:12px;background:#3a2618;color:#fff}</style>
</head><body><div><h1>No hay conexión a internet</h1>
<p>Para ingresar productos se necesita señal. Revise los datos o el wifi e intente de nuevo.</p>
<button onclick="location.reload()">Intentar de nuevo</button></div></body></html>`;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(
    fetch(event.request).catch(() =>
      new Response(OFFLINE_HTML, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    )
  );
});
