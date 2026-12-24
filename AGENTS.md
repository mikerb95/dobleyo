# AGENTS.md — Reglas y Convenciones para Agentes de IA

> Este documento establece las reglas, convenciones y estándares que **todo agente de IA** debe seguir al contribuir al proyecto DobleYo Café.  
> Última actualización: 2026-10-18

---

## 1. Información del Proyecto

| Campo | Valor |
|---|---|
| **Nombre** | DobleYo Café |
| **Dominio** | dobleyo.cafe / en.dobleyo.cafe |
| **Stack** | Astro 7 (SSR) + React 19 + Express 4 + Turso (libSQL/SQLite) + Vercel |
| **Tipo de módulo** | ESM (`"type": "module"` en package.json) |
| **Node.js** | 24.x (`engines` en package.json) |
| **Lenguaje de código** | Inglés (variables, funciones, clases, nombres de archivo) |
| **Lenguaje de comentarios** | Español Colombia (comentarios en código, commits, docs) |
| **Lenguaje de UI** | Español Colombia (primario) + Inglés (para angloparlantes que viven en Colombia) |
| **Moneda primaria** | COP (Peso colombiano) |
| **Moneda secundaria** | USD (versión USA) |

---

## 2. Estructura del Proyecto

```
dobleyo/
├── api/                  # Vercel serverless entry points
│   └── index.js          # Express app wrapper for Vercel (paridad con server/index.js)
├── apps/
│   └── mobile/           # App móvil (Expo), proyecto aparte del sitio web
├── packages/
│   └── shared/           # Código compartido web + móvil (p. ej. textos de workflow.ts)
├── db/
│   └── schema.sql        # Schema Turso/libSQL (fuente de verdad)
├── docs/                 # Documentación técnica y funcional
├── public/
│   └── assets/
│       ├── css/styles.css  # CSS global (variables, layout, componentes)
│       ├── js/             # Scripts vanilla del cliente (cart, auth, footer, confirmacion...)
│       ├── img/            # Imágenes estáticas
│       └── data/           # JSON de datos estáticos
├── server/
│   ├── index.js          # Express standalone server
│   ├── db.js             # Cliente Turso/libSQL: query(), getClient(), withTransaction()
│   ├── jobs/             # Tareas de mantenimiento (reconcileQuants.js)
│   ├── middleware/        # Rate limiting, idempotencia, permisos de finca
│   ├── migrations/        # Migraciones incrementales y seed de demo
│   ├── routes/            # Routers Express por módulo
│   │   └── production/   # Sub-routers del módulo de producción
│   └── services/          # Lógica de negocio (email, MercadoLibre, audit, costos, envíos)
├── src/
│   ├── components/        # Componentes Astro + React
│   │   ├── home/         # Secciones de la portada (ES/EN)
│   │   ├── shop/         # Secciones de páginas de compra y contenido
│   │   └── workflow/     # Bandeja "Qué sigue" del admin
│   ├── data/              # Datos estáticos TypeScript (products.ts)
│   ├── i18n/              # Traducciones JSON (es.json, en.json)
│   ├── layouts/           # Layouts (Layout, AdminLayout, AppLayout, MobileLayout)
│   ├── lib/               # Lógica pura con tests (flags, products, brew, gifts, lot...) y *.server.ts con BD
│   ├── scripts/           # Motion del cliente: motion/ (núcleo), home/, shop/
│   ├── styles/            # motion.css (estilos de elementos creados por JS)
│   └── pages/             # Páginas Astro (SSR/SSG)
│       ├── admin/         # Panel de administración y app operativa (/admin/*)
│       ├── en/            # Versión en inglés
│       ├── finca/         # Landing pages de fincas [slug].astro
│       └── t/             # Trazabilidad QR [code].astro (apagada: SHOW_TRACEABILITY)
├── LICENSE               # Licencia propietaria (codebymike.net)
├── AGENTS.md             # Este archivo, reglas para agentes IA
├── CLAUDE.md             # Instrucciones específicas para Claude
└── package.json          # Dependencias y scripts (workspaces: apps/*, packages/*)
```

---

## 3. Convenciones de Código

### 3.1 JavaScript / TypeScript

- **Módulos**: ESM exclusivamente (`import`/`export`). Nunca `require()` / `module.exports`.
- **Async**: Siempre `async/await`. No callbacks ni `.then()` chains para lógica de servidor.
- **Error handling**: `try/catch` en toda ruta Express con `res.status(500).json({ error: '...' })`.
- **Variables**: `camelCase` para variables y funciones, `PascalCase` para componentes React/Astro.
- **Constantes**: `UPPER_SNAKE_CASE` para constantes de configuración.
- **Archivos**: `kebab-case.js` para rutas y utilidades, `PascalCase.jsx/.astro` para componentes.
- **Strings**: Template literals (backticks) para interpolación. Single quotes para strings simples.
- **Imports**: Ordenar: 1) Node built-ins, 2) npm packages, 3) proyecto (absolutos), 4) proyecto (relativos).

```javascript
// ✅ Correcto
import crypto from 'crypto';
import express from 'express';
import { query } from '../db.js';
import { logAudit } from '../services/audit.js';

// ❌ Incorrecto
const express = require('express');
```

### 3.2 SQL (Turso / libSQL)

- **Nombres de tabla**: `snake_case` en plural (`production_orders`, `roast_batches`)
- **Columnas**: `snake_case` (`created_at`, `user_id`, `lot_code`)
- **Placeholders**: `?` posicionales. Nunca `$1, $2` ni interpolación de strings.
- **Dialecto SQLite**: fechas con `datetime('now')` (no `NOW()`), sin casts `::text`, `BOOLEAN` como 0/1, `INTEGER PRIMARY KEY AUTOINCREMENT` para PKs y `TEXT` para JSON. El id insertado sale de `RETURNING id` o `lastInsertRowid`.
- **Migraciones**: Archivos en `server/migrations/` con nombre descriptivo (`add_<cambio>.js`), idempotentes.

```sql
-- ✅ Correcto
SELECT o.id, o.total FROM orders o WHERE o.user_id = ? AND o.status = ?;

-- ❌ Incorrecto (placeholders de PostgreSQL, interpolación)
SELECT * FROM orders WHERE user_id = $1 AND status = '${status}';
```

### 3.3 CSS

- **Variables**: Usar siempre CSS custom properties definidas en `:root` de `styles.css`.
- **Breakpoints estándar** (mobile-first con `min-width`):
  - `--bp-sm: 480px` — Mobile landscape
  - `--bp-md: 768px` — Tablet
  - `--bp-lg: 1024px` — Desktop
  - `--bp-xl: 1400px` — Wide desktop
- **Colores**: Solo variables (`var(--coffee)`, `var(--accent)`). Nunca hex hardcodeados en componentes.
- **Enfoque**: Mobile-first. Estilos base para mobile, `@media (min-width: ...)` para desktop.
- **Unidades**: `rem` para tipografía/espaciado, `px` para borders/shadows, `%`/`vw` para layout.
- **Touch targets**: Mínimo `44px × 44px` para elementos interactivos en mobile.
- **CSP pública sin `'unsafe-inline'` en `script-src`** (`vercel.json`): todo lo que se ejecute en línea queda bloqueado en producción, aunque en local funcione, porque los headers solo existen desplegados. Usar `<script>` normal de Astro (`assetsInlineLimit: 0` lo emite como archivo). No usar en páginas públicas `<script is:inline>` con cuerpo, `define:vars`, atributos `onclick=` ni islas `client:*`, cuyo arranque Astro escribe en línea. Scripts que deban correr en cada navegación: `astro:page-load` con guarda `dataset.jsInit`.
- **Espacios en plantillas Astro**: `compressHTML: true` en `astro.config.mjs` conserva el espacio entre elementos en línea escritos en líneas distintas (Astro 7 usa `'jsx'` por defecto y lo borraría). Por lo mismo, dos expresiones `{a}` y `{b}` en líneas separadas dejan un espacio entre ellas: si deben ir pegadas, escribirlas en la misma línea.
- **Header público**: se compacta y se oculta al hacer scroll (`layout.js`). Todo lo que se pegue debajo de él (`position: sticky`, paneles fijos) usa `top: calc(var(--nav-offset) + Xrem)` con `transition: top var(--nav-dur)`, nunca un `top` fijo ni `--header-height` (quedaría tapado o con hueco). `--header-top`/`--header-height`/`--page-offset-top` son métricas en reposo, solo para el relleno de `<main>` y el hero. No poner `transform` en `.site-header`: el buscador y la vista previa del carrito son `position: fixed` dentro de él.

```css
/* ✅ Correcto — Mobile first */
.product-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 1rem;
}
@media (min-width: 768px) {
  .product-grid { grid-template-columns: repeat(2, 1fr); }
}
@media (min-width: 1024px) {
  .product-grid { grid-template-columns: repeat(3, 1fr); }
}

/* ❌ Incorrecto — Desktop first, hardcoded color */
.product-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  background: #f7f3ef;
}
@media (max-width: 768px) {
  .product-grid { grid-template-columns: 1fr; }
}
```

### 3.4 Componentes Astro / React

- **Astro**: Para contenido estático y páginas. `PascalCase.astro`.
- **React**: Solo para interactividad del cliente (formularios complejos, mapas, animaciones). `PascalCase.jsx`.
- **Props**: Documentar con JSDoc o TypeScript interfaces.
- **Layouts**: Toda página debe usar un Layout (`Layout.astro`, `AdminLayout.astro`, `AppLayout.astro`).
- **SEO**: Toda página debe incluir `<Head>` con title, description, canonical URL, og:tags.
- **`lang` attribute**: Dinámico según idioma (`es` o `en`).

### 3.5 API REST

- **Formato de respuesta**:
  ```json
  { "success": true, "data": { ... } }
  { "success": false, "error": "Mensaje descriptivo", "code": "ERROR_CODE" }
  ```
- **HTTP status codes**: 200 OK, 201 Created, 400 Bad Request, 401 Unauthorized, 403 Forbidden, 404 Not Found, 409 Conflict, 422 Unprocessable Entity, 500 Internal Server Error.
- **Autenticación**: HttpOnly cookie `auth_token` con JWT. Middleware `authenticateToken` y `requireRole('admin')`.
- **Paginación**: `?limit=20&offset=0` → respuesta incluye `{ data, total, limit, offset }`.
- **Validación**: `express-validator` en toda ruta que acepte input del usuario.

### 3.6 Inventario de bodega — reglas no negociables

El stock físico se gobierna con un libro de movimientos append-only. Al tocar cualquier cosa relacionada con ubicaciones o existencias:

- **Nunca escribir `storage_quants` directamente.** Es una proyección. La única puerta de escritura es `postMovement()` en `server/services/storageService.js`, que asienta el movimiento y actualiza la proyección en la misma transacción. Si alguna vez divergen, el ledger es la verdad: `rebuildQuants()` la regenera.
- **Nunca hacer `UPDATE` ni `DELETE` sobre `storage_movements`.** Para corregir, se asienta un movimiento inverso (`adjustment` o `count_correction`) con motivo. El historial no se reescribe.
- **Nunca hardcodear una lista de ubicaciones en el front.** Se leen de `GET /api/storage/locations?state=green|roasted|packaged`. La ocupación la calcula el servidor; no sumar filas en el navegador (las tablas vienen paginadas).
- **Nunca borrar un maestro** (`warehouses`, `storage_zones`, `storage_locations`). Se desactivan (`is_active = 0`), y solo si no tienen existencias. El historial los referencia.
- **El `code` de una ubicación es inmutable.** Cambiarlo reescribiría el significado de los movimientos ya asentados. Si hay que renombrar, se desactiva y se crea otra.
- **Toda mutación de stock acepta `movement_uid`** como clave de idempotencia (la cola offline del móvil reintenta). Un reintento devuelve el movimiento original, no duplica.
- **`logAudit()` va fuera de `withTransaction()`.** Usa el cliente no transaccional; llamarlo dentro auto-bloquea la escritura (`SQLITE_BUSY`) y el registro se pierde en silencio, porque `logAudit` traga sus propios errores.
- **Los deltas negativos no van por UPSERT.** SQLite evalúa el `CHECK (qty_kg >= 0)` sobre la fila candidata del INSERT antes de resolver el conflicto, así que todo decremento falla. Leer, calcular y escribir el valor absoluto.

Salud del inventario: `node server/jobs/reconcileQuants.js [--fix]`.

### 3.7 Costeo de producción — reglas no negociables

El costo de un lote vive en `lot_costs`, un registro por evento (etapa + tipo + paso origen). Al tocar costos:

- **Nunca agregar columnas de costo a las tablas de etapa.** Un lote se envía a tostión en varios envíos y se empaca en varios empaques; el costo se ata al evento, no a la etapa. La única puerta de escritura es `recordCost()` en `server/services/costService.js`.
- **El costo por kg se recalcula en cada transformación.** El pago al caficultor se divide entre los kilos que **ingresaron a bodega** (no los cosechados) y, tras el tueste, entre los kilos que **salieron** del tostador. La merma la absorbe el café vendible. No usar el peso de la etapa anterior como denominador.
- **Contabilizar nunca bloquea el paso de producción.** `trackCost()` se llama después de que el registro quedó guardado y traga sus errores. Un fallo deja el costo con `accounting_entry_id` en NULL, nunca sin cosecha registrada.
- **Los asientos nacen en `borrador`.** Un admin los publica desde finanzas. Para corregir un costo se usa `updateCost()`, que reversa el asiento anterior; nunca editar `accounting_entry_lines` a mano.
- **Los costos son opcionales y solo de admin.** Las rutas los descartan si `req.user.role !== 'admin'`; el front los oculta con `data-roles="admin"`. Un paso sin costo se guarda igual.
- **Lo pagado al caficultor no se duplica.** Vive solo en `lot_costs` con `cost_type = 'farmer_payment'`; el comparativo de precio FNC lee de ahí. El peso de origen es `coffee_harvests.harvest_weight_kg`.
- **Los insumos de empaque van en `packaging_supplies`, no en `products`.** `products.category` tiene un CHECK que SQLite no permite alterar sin reconstruir la tabla. Su stock puede quedar negativo: el empaque físico ya ocurrió y se señala el faltante en vez de bloquear.

### 3.8 Cards de producto y buscador — reglas no negociables

Las cards de la home, el catálogo y los resultados de búsqueda deben mostrar exactamente las mismas señales. Al tocarlas:

- **Los helpers de presentación viven en `src/lib/products.ts` y son puros.** `getRating()`, `getNotes()`, `formatWeight()`, `getStockLevel()` y `stockLabel()`. Ese módulo lo importa también el navegador (la tienda repinta las cards al filtrar), así que **no puede importar nada que toque la BD**. Todo lo que consulte Turso va en `src/lib/products.server.ts`.
- **La calificación efectiva la decide `getRating()`, no `products.rating`.** El campo `rating` es editorial. Cuando hay reseñas aprobadas se muestra su promedio con el conteo al lado; sin reseñas se muestra el editorial **sin** número, para no insinuar prueba social inexistente. Filtros y ordenamientos usan el valor efectivo.
- **`aggregateRating` en JSON-LD solo con reseñas aprobadas reales.** Nunca emitir un `ratingCount` fijo ni un `ratingValue` de 0. Es motivo de acción manual en Google.
- **Los agregados de reseñas se piden con `reviewAggregateSql(alias)`** (`server/utils/reviews.js`), compartido por Express y el SSR. No duplicar la subconsulta.
- **La card es `ProductCard.astro` (`.pcard`) y nadie la vuelve a pintar desde JS**: el catálogo oculta y reordena las cards del servidor. Sus estilos van con alcance en el componente. Siguen globales en `styles.css` `.stars-rating*`, `.card-notes`, `.card-note`, `.stock-badge` y `.sca-pill`, que usan otras páginas.
- **Compra desde la card**: el botón lleva `data-pc-add` (no `data-add`, que maneja `layout.js` para los kits de regalos) y lo atiende `src/scripts/productCard.ts`, que pasa la card a selector de cantidad y la mantiene al día con `cart:changed`. La cantidad sale siempre del carrito guardado, nunca de un contador propio. Tope: el stock (o 99). Al agregar, la foto vuela a la miniatura de su renglón en el drawer (`flyToCart`, Web Animations sin GSAP; se apoya en que `cart:added` abre y pinta el drawer de forma síncrona y en las clases `.cart-drawer__item[data-id]` y `.cart-drawer__item-img`: si se cambia el drawer, conservarlas).
- **Pie de la card**: el botón va debajo del precio y al lado solo desde 19rem de card (consulta de contenedor), para que toda la rejilla quede igual; el ancho sale del texto más largo en inglés ("$28,800 COP per 100 g"). No volver a decidirlo con `flex-wrap` solo: con precios de distinto largo, unas cards de la fila quedaban apiladas y otras no.
- **Una sola insignia por card**, en este orden: Agotado, Últimas N, Oferta, Más vendido, Nuevo. El precio va con el peso y el precio por 100 g o 100 ml (`unitPrice()` en `src/lib/products.ts`).
- **Notas de cata, perfil de taza (acidez, cuerpo, balance) y puntaje SCA están ocultos al público por decisión de negocio (oct 2026).** Los gobierna `SHOW_CUPPING` en `src/lib/flags.ts` (cards, fichas de producto, ticket del lote en la portada, `/t/[code]`, `/mayoristas` y etiquetas impresas) y su espejo en `public/assets/js/trazabilidad.js` y `en-traceability.js`. La operación los sigue registrando. Todo lugar nuevo que los muestre debe pasar por ese interruptor.
- **La trazabilidad pública está apagada (oct 2026).** `SHOW_TRACEABILITY` en `src/lib/flags.ts` redirige `/trazabilidad`, `/traceability` y `/t/[code]` a la tienda y oculta sus enlaces y el QR de la portada. No enlazar esas rutas ni prometer QR o trazabilidad en copy nuevo sin pasar por ese interruptor.
- **El buscador debe funcionar sin JavaScript.** El formulario es un GET a `/buscar` (`/search` en EN); las sugerencias en vivo de `GET /api/products/search` son mejora progresiva.
- **`GET /api/products/search` va declarado antes de `GET /:id`.** Si no, Express resuelve `search` como el id de un producto.
- **Las páginas de resultados van `noindex` y bloqueadas en `robots.txt`.** Generan URLs infinitas y duplican el catálogo; la que posiciona es `/tienda`.

---

### 3.9 Motion de la portada — reglas no negociables

La portada ES y EN comparten componentes (`src/components/home/`) y un solo módulo de motion (`src/scripts/home/index.ts` sobre `src/scripts/motion/core.ts`). Al tocarlos:

- **El HTML del servidor es el estado final.** Las timelines parten de un estado inicial y terminan en lo que ya pinta el servidor. Sin JS o con `prefers-reduced-motion` no se monta nada y todo queda visible.
- **Una pieza por sección, registrada con `registerPiece()`** (con el selector de su sección si vive entera en ella: se monta tarde si queda bajo la primera pantalla, ver 3.21). Todo lo que no revierte `gsap.context` (observers, listeners, `gsap.ticker`) se limpia con `addCleanup`; el núcleo desmonta en `astro:before-swap` por el ClientRouter.
- **Nada de `gsap.from` sobre elementos con `transition` de CSS en la misma propiedad** sin `clearProps`: el valor final queda mal. Los estados (etapa activa, fila encendida) se manejan con clases y CSS.
- **Los datos de la ficha salen de `getFeaturedLot()`** (`src/lib/lot.server.ts`). Nunca inventar cifras: sin BD se muestra el ejemplo con la etiqueta "Ejemplo ilustrativo".
- **Lógica pura en `src/lib` con tests** (`lot.ts`, `motion/contours.ts`, `qr.ts`). Textos de la portada en `home.*` de los diccionarios, con paridad ES/EN.
- **Estilos de elementos creados por JS** (odómetro, halo del cursor) en `src/styles/motion.css`, no con scope de Astro.
- **Hero de la portada ES (película):** `HomeHero.astro` pinta `hero-film.mp4` (45 s, 10 tomas; `hero-film-sm.mp4` es un recorte vertical propio para móvil) en WebGL2 (`src/scripts/home/filmGl.ts`) con revelado, grano y cambio de toma que se deshace en granos de café. La tabla de tomas de `src/lib/heroFilm.ts` es la única fuente del corte: capítulos, puntos que señala la anotación y recorte móvil. Si se cambia una toma, volver a montar con `node scripts/build-hero-video.mjs` (necesita ffmpeg; lee `public/assets/vids/hero.mp4`) y correr sus tests. Sin WebGL queda el `<video>` normal; sin JS o con movimiento reducido, el póster y la barra de capítulos desactivada. La nota de la toma nunca se pone sobre el texto: la dirección se decide una vez por toma (`chooseDir` en `src/scripts/home/hero.ts`).
- **Páginas de compra** (tienda ES/EN, suscripción, regalos) usan `src/scripts/shop/index.ts` con el mismo núcleo y componentes en `src/components/shop/`. Lo que es información o funcionalidad (reacomodar el calendario de pedidos, cambiar de kit) vive en el script del componente y funciona sin motion. Las piezas de motion solo animan.
- **Catálogo de la tienda** (`src/components/shop/Catalog.astro`, compartido ES/EN): la lógica (filtros por facetas, conteos, orden, histograma, URL) es pura y con pruebas en `src/lib/catalog.ts`; el funcionamiento va en `src/scripts/shop/catalogFilters.ts` y el motion en `src/scripts/shop/catalog.ts`. Reglas:
  - La página se prerenderiza: el servidor pinta todo el catálogo en orden de relevancia con los conteos del catálogo completo y el navegador aplica lo que traiga la URL. El estado se escribe con `replaceState` (claves `f`, `cat`, `origin`, `process`, `roast`, `min`, `max`, `rating`, `sort`, iguales en los dos idiomas) para que sobreviva al volver de una ficha.
  - Las cards no se repintan: se ocultan con `hidden` y se reordenan en el DOM. Antes de tocar la rejilla se emite `shop:beforerender` y después `shop:render` sobre `#shopResults` (`detail.instant` cuando no debe animarse, como al llegar con filtros en la URL). El motion toma la foto con Flip en el primero y anima en el segundo. Conservar los dos eventos.
  - Un grupo de filtros solo se muestra si separa productos (dos opciones o más; la calificación, si algún umbral deja parte del catálogo), decidido sobre el catálogo completo para que la barra no salte. Las opciones y los filtros rápidos que darían cero se desactivan pero siguen a la vista con su 0 (decisión del usuario, 2026-12-22).
  - En celular la barra no se pega (al bajar aparece el botón flotante "Filtrar y ordenar" y el orden está también dentro del panel); desde tablet se pega bajo el header y solo es opaca mientras está pegada (`.is-stuck`, con un `IntersectionObserver`, sin leer layout al hacer scroll).
  - Estilos globales con prefijo `.ctlg` porque el script crea las píldoras de filtros aplicados.
- **Secciones compartidas** (`src/components/shop/`: `DarkHero`, `FeatureGrid`, `NumberedList`, `ChipRow`, `CtaBand`, `PostCard`) las anima `src/scripts/shop/sections.ts`; las piezas de página solo animan su pieza central. Una página nueva de compra o contenido se arma con ellas antes de crear estilos propios.
- **Mostrador de la tienda** (`ShopHero.astro`, motion en `src/scripts/shop/counter.ts`): los cafés como bolsas en una repisa de roble a la luz de una ventana. Cada bolsa es un enlace a su ficha (decisión del usuario, 2026-12-22: antes filtraba por origen). Las bolsas siguen el empaque real (perla con rombos en cobre, cierre negro, válvula, etiqueta de origen, bandas cruzadas y base espresso) y se dibujan con dos símbolos SVG compartidos (`bagUnder` y `bagOver`) con la etiqueta de cada café en medio; lo que se lee (nombre, precio, peso) va en la cenefa en HTML, y la cenefa oculta el peso con una consulta de contenedor cuando no cabe. Un elemento que se anima por bolsa (el brillo) no puede vivir dentro de un símbolo: `querySelector` no llega a las copias de `<use>`. La sombra de la rama es una máscara ya difuminada (`public/assets/img/tienda/sombra-rama.webp`, se regenera con `node scripts/build-shelf-shadow.mjs`): difuminarla con `filter` en el navegador repintaba en cada cuadro mientras se mece. La etiqueta pintada se arma con `labelLayout()` y `fit()`: el texto se achica hasta caber y, si no cabe, `textLength` lo ajusta al ancho; un dato que falte acorta la etiqueta en vez de dejar un rótulo vacío. Las consultas de contenedor de la cenefa van después de las de pantalla (si no, las pisan). La repisa se ancla al alto del dibujo de la bolsa (`--art-h`, contado desde `--pad-t`) y no al de la cenefa, que puede crecer (nombre hasta en dos renglones; `--tag-h` es su alto mínimo): si se cambia el ancho de las bolsas, tienen que caber en la fila sin encogerse, porque la repisa se calcula con `--bag-w`. La rama y el polvo solo corren con `.is-live`, que el script pone mientras la escena está en pantalla, y la rama solo se mece desde 768 px: su vaivén repinta la capa en cada cuadro (máscara, mezcla y transformación dentro del haz enmascarado; `will-change` lo empeora). Como mucho tres bolsas.
- **Piezas centrales por página**: `BrewGuide` (guías, cifras sacadas de la receta con `src/lib/brew.ts`), `SupplyLine` (partners), `RefFlow` (afiliados, siempre con "Ejemplo ilustrativo" y sin montos), `ProductStack` (accesorios), `GiftBox` (regalos) y `DeliveryBags`/`DeliveryCalendar` (suscripción). Cada una tiene su pieza de motion en `src/scripts/shop/<página>.ts`.
- **Cierre de página claro** (`CtaBand`): el footer ya es oscuro (tokens `--footer-*`); no apilar dos bloques oscuros al final.
- **Títulos sobre fondo oscuro**: la regla global `h1, h2 { color: var(--espresso) }` gana sobre un color heredado; dale color propio al título (así se perdieron los h1 de las páginas EN).
- **Portada ES con la tienda primero:** debajo del hero van `CoffeeShelf` (cafés con "Agregar al carrito" y la tarjeta de suscripción con `SUBSCRIPTION_DISCOUNT_PERCENT`) y `CacaoShelf`; la historia (`TraceJourney`, `Manifesto`, fincas) va después. Ambos son solo ES (la portada EN es propia), por eso sus textos no están en `home.*`. Sus botones usan `data-add` y no la clase global `.btn-add` (la fuerza a un círculo de 40 px); el clic lo maneja `public/assets/js/home.js` sobre `[data-shop-grid]`.
- **Sin emojis en el sitio público.** Los íconos van con `src/components/Icon.astro` (SVG de trazo, `currentColor`); si falta uno, se agrega al set. Las ★ de calificación y los ✓ de confirmación sí se permiten.
- **Sin trazabilidad en páginas públicas** mientras `SHOW_TRACEABILITY = false`: nada de QR, códigos de lote ni esa palabra en piezas nuevas.

### 3.10 Flujo guiado de producción ("Qué sigue") — reglas no negociables

La operación de la línea (cosecha → bodega verde → maquila → bodega tostado → empaque → etiqueta) se registra desde `/admin/produccion` en la web y desde la app móvil. Las 6 páginas por etapa siguen existiendo como historial ("Registros por etapa"). Al tocar el flujo:

- **La bandeja se deriva, no se guarda.** `server/services/workflowService.js` reconstruye el estado de cada lote desde las tablas operativas y deduce las tareas (`GET /api/coffee/workflow/queue` y `/workflow/lots/:lotId`). Es solo lectura: no agregar tablas de "tareas" ni escribir desde ahí. Los pasos se registran en los `POST /api/coffee/*` de siempre.
- **La lógica de urgencia es pura y tiene tests.** `buildLots`, `tasksForLot`, `buildQueue` y `buildJourney` no tocan la BD; `loadSnapshot` es la única consulta. Los umbrales (días de maquila, reposo del tostado, frescura) son constantes exportadas al inicio del servicio.
- **El servidor devuelve datos; el texto vive en `packages/shared/src/workflow.ts`.** `describeTask`, `describeEvent` y `describeQueue` redactan en es-CO lo que ven la web y el móvil. Una frase nueva se agrega ahí, no en cada cliente. Las tareas se nombran por su objetivo ("Recoger de la maquila el café de La Sierra"), no por la tabla.
- **Un paso = un momento del operario, aunque sean dos registros.** Recibir de la maquila hace `roast-retrieval` y luego `roasted-storage`; empacar hace `packaging` y luego `labels/generate-from-lot`. Si el segundo falla, el primero ya quedó y la bandeja muestra la tarea pendiente ("Ubicar en bodega", "Etiquetar"): nunca revertir el primero.
- **Al cerrar un paso se ofrece el siguiente del mismo lote.** Casi siempre registra una sola persona; no devolverla a la lista si puede seguir.
- **El caficultor solo ve lotes de sus fincas** (o sin dueño en `farms`, mismo criterio permisivo de `assertFarmOwnership`) y solo las tareas `store_green` y `send_roasting`.
- **Móvil sin señal:** los pasos simples quedan en la cola persistida con `client_op_id`. Los encadenados solo encolan el primer registro; el segundo se completa desde la bandeja cuando llega al servidor. Generar etiquetas requiere señal. La app precarga la ficha de los lotes con tareas para poder abrirlos sin cobertura.
- **App de registro paso a paso (`/admin/registrar`, PWA).** `src/components/registro/`: una pregunta por pantalla para celular, instalable con `public/registrar.webmanifest` y `public/registrar-sw.js` (el service worker solo muestra un aviso sin conexión; no guarda datos). Los flujos se describen como pasos en `flows.js` y los ejecuta `Wizard.jsx` (presentación y avisos en 3.16.1); reutilizan `postStep`, `useLot`, `useQueue`, `useFarms` y `useLocations` de `workflow/data.js` y los mismos `POST /api/coffee/*`. Un paso nuevo del pipeline se agrega en los dos clientes (hoja del hub y `taskFlow`). Si un flujo encadena dos registros y falla el segundo, el `submit` devuelve un cierre con aviso en vez de lanzar el error: reintentar crearía un lote repetido.
- **Inventario inicial (`POST /api/coffee/opening-stock`, solo admin).** `registerOpeningStock()` crea el lote directamente en su etapa actual (verde en bodega, tostado en bodega o empacado), en una transacción. Las etapas anteriores se escriben con la nota "Inventario inicial" y ubicación de texto `INVENTARIO-INICIAL`; solo la existencia de hoy entra al ledger con `reason_code = 'opening_balance'`. Sin el verde de origen se asume una merma de tueste del 16 % (`OPENING_ROAST_LOSS_PCT`). Las bolsas pasan por `createPackaging()`: con `productId` (y `variantId` si el producto tiene variantes activas) se suman a ese stock con movimiento `entrada` y `scheduleStockSync`; sin él se crea el producto inactivo con precio 0, con nombre, origen, proceso y tueste legibles ("Huila Bourbon", "Huila", "Lavado", "Medio") que arma `packagedProductFields()` de `server/utils/lotLabels.js`, nunca con los códigos del lote (el producto puede terminar en la tienda tal cual). Ese archivo copia los vocabularios de `packages/shared/src/workflow.ts` porque el servidor no importa TypeScript: un código nuevo va en los dos. El valor declarado (`valueCop`) va a `lot_costs` sin asiento contable (es saldo inicial, no un pago de hoy). Bolsas con etiqueta propia: marca `PRELABELED_NOTE` en las notas del empaque, que `workflowService` excluye de la tarea "Etiquetar".
- **Finca escrita a mano:** con `farmName`, `POST /api/coffee/opening-stock` y `POST /api/coffee/harvest` (solo admin) la agregan al maestro con `ensureFarm()`: queda a nombre del admin y con `is_published = 0`. Los caficultores no usan el panel (decisión del dueño), así que no hace falta pasarla a otro dueño.
- **Sesión en la app y en el hub:** usar `fetchWithSession()`/`useApi` de `src/lib/api.js`, que renuevan el token vencido antes de rendirse. No llamar a `fetch` directo contra endpoints con sesión.
- **Estilos del hub en `src/components/workflow/workflow.module.css`**, derivados de los tokens del admin con `color-mix`. Los títulos llevan `.hub`/`.sheet` delante porque `.erp-content h1/h2/h3` del layout les gana en especificidad.

### 3.11 Correo (Resend) — reglas no negociables

Todo correo sale por `server/services/email.js`. Al agregar o tocar uno:

- **Un solo punto de salida: `sendEmail()`.** Nunca llamar a `resend.emails.send` directo. `sendEmail` revisa la lista de supresión, agrega la versión de texto plano, la etiqueta `category` (filtro en el panel de Resend) y la `idempotencyKey`.
- **Revisar `success`, no esperar excepciones.** El SDK de Resend no lanza ante un rechazo (responde `{ data, error }`) y las funciones del servicio tampoco. Si un flag en BD marca "correo enviado" (p. ej. `confirmation_email_sent_at`), solo se escribe cuando `r.success` es `true`.
- **Escapar todo dato de usuario con `esc()`** (o `escMultiline()` para texto con saltos de línea). Nombres, mensajes de contacto y direcciones llegan sin filtrar.
- **Plantilla común `layout()`** con los bloques `p`, `small`, `note`, `infoBox`, `button` y `fallbackLink`. Tablas y estilos en línea: nada de flex, grid ni variables CSS (los clientes de correo no los soportan). Los colores de marca están en el objeto `C`, copiados de `:root`. Sin `border-left` de acento: las cajas usan fondo tintado.
- **Tono:** "usted" en transaccionales (cuenta, pedidos, suscripción, contacto); "tú" solo en el boletín.
- **Idioma de los correos de pedido**: confirmación, despacho, novedad, entregado y cambios de estado salen en el idioma con el que se compró (`customer_orders.lang`, lo guarda `POST /api/orders`; NULL = español). Toda ruta que mande uno de esos correos lee `lang` del pedido y lo pasa; los enlaces van al sitio de ese idioma (en.dobleyo.cafe en inglés, con `trackingPageUrl(ref, { lang })`). Un texto nuevo de esos correos se escribe en los dos idiomas.
- **Idioma de los demás correos al cliente** (desde 2026-12-23):
  - **Cuenta** (confirmación, bienvenida, recuperar contraseña y aviso de contraseña cambiada): el idioma de la página desde la que se pidió (`lang` en el cuerpo de `register`, `resend-verification`, `forgot-password`, `reset-password` y en la consulta de `GET /api/auth/verify`) o, si no lo dice, el de Mi cuenta (`user_preferences.language`, que `register` guarda en `'en'` cuando la cuenta se crea desde el sitio en inglés). Sus enlaces en inglés van a `en.dobleyo.cafe/verify-email`, `/forgot-password` y `/reset-password` (`src/pages/en/`), que usan los mismos scripts que las páginas en español con textos propios según `<html lang>`.
  - **Boletín**: `newsletter_subscribers.lang` (lo envía `footer.js`); la bienvenida y su enlace de baja (`en.dobleyo.cafe/unsubscribe`) salen en ese idioma. Las campañas salen tal como se escriben en el panel, sin traducir el pie.
  - **Suscripción**: `subscriptions.lang` (lo envía `suscripcion.js`); cobro fallido, cancelación y cada pedido que genera el cobro (`customer_orders.lang`) salen en ese idioma.
  - NULL o sin dato = español. Un texto nuevo de estos correos también se escribe en los dos idiomas.
- **Baja del boletín**: `/desuscribirse` y `en.dobleyo.cafe/unsubscribe` comparten `src/components/NewsletterUnsubscribe.astro`. Las páginas son estáticas: `desuscribirse.js` lee el `?token=` del enlace y da de baja con un clic; si el enlace ya no sirve, pide el correo. No ponga en el frontmatter lógica que dependa de la URL: no corre en cada visita.
- **Invitados**: los correos de pedido reciben `hasAccount` (`hasAccountSql()` de `server/services/guestOrders.js`). Sin cuenta no se invita a "su cuenta" ni a reseñar allí: se pide responder el correo.
- **Idempotencia para eventos que se pueden repetir** (webhooks, reintentos de cron): clave estable del tipo `order-confirmation/<ref>`. Resend descarta duplicados con la misma clave durante 24 h.
- **El boletín lleva `List-Unsubscribe` + `List-Unsubscribe-Post`** (RFC 8058). La baja de un clic es `POST /api/emails/newsletter/unsubscribe?token=` y debe seguir siendo idempotente.
- **Rebotes y quejas:** el webhook `POST /api/emails/webhook` (firma Svix con `RESEND_WEBHOOK_SECRET`, cuerpo crudo en `req.rawBody`) llena `email_suppressions`. Una queja también da de baja del boletín. Desbloquear se hace desde `/admin/boletin`.
- **Verificación obligatoria solo para cuentas nuevas.** El login rechaza (403, `EMAIL_NOT_VERIFIED`) las cuentas sin verificar creadas desde `EMAIL_VERIFICATION_REQUIRED_SINCE` en `server/routes/auth.js`. No mover esa fecha hacia atrás: bloquearía a clientes que se registraron cuando era opcional. Google y Apple crean cuentas ya verificadas.
- **Respuestas genéricas** en `forgot-password` y `resend-verification`: nunca revelar si un correo tiene cuenta. Los tokens de restablecimiento se guardan hasheados (SHA-256), duran 1 h, son de un solo uso y se consumen con un `UPDATE ... RETURNING` atómico.

---

### 3.12 Sistema visual del panel admin: reglas no negociables

El panel se ve como un ERP, no como una plantilla de SaaS. Tokens y utilidades viven en `src/layouts/AdminLayout.astro`; las páginas no redefinen colores ni fuentes.

- **Tipografía**: IBM Plex Sans para la interfaz y IBM Plex Mono (`var(--font-mono)`, clases `.mono`/`.num`) para cifras, IDs, fechas y horas. Las cargan `Head.astro` con `isAdmin`. Nada de Inter, serif ni `ui-monospace` suelto.
- **Sin franjas de color laterales** (`border-left`, `::before` de 3 px) en tarjetas, KPIs, avisos ni menú. El activo del menú es un tinte (`--active-bg`).
- **Indicadores**: `.kpi-grid` + `.kpi-tile` forman una sola franja dividida por líneas. Máximo 4-5 por pantalla, y solo métricas que lleven a una decisión. El delta va como texto (`▲ +12,4%`) con color semántico, nunca en píldora.
- **Estados**: punto + texto con `.status .status--paid|confirmed|pending|cancelled|ok|info|warn|error`. Nada de badges sólidos en colores arbitrarios.
- **Piezas compartidas**: `.page-header` (breadcrumb, `.page-title`, `.page-meta` con periodo y zona horaria), `.panel`/`.panel-header`/`.panel-title`, `.seg` (control segmentado con `aria-pressed`), `.chip`, `.count`, `.erp-table` con `th.num`/`td.num` y `tfoot` para totales, `.btn`/`.btn-primary`/`.btn-sm`.
- **Contenido generado con JS**: los estilos scoped de Astro no le llegan. Usar `<style is:global>` acotado a una clase raíz de la página (`.sales`, `.au`) y escapar todo dato con `esc()` de `src/lib/html.ts` antes de `innerHTML` (o construir nodos con `textContent`). Un `href` o `src` con un valor externo va como `esc(safeUrl(valor))`: `safeUrl()` solo deja pasar http(s). Los mensajes de error (`err.message`) también se escapan.
- **Inputs dentro de componentes propios** necesitan una clase: `input[type="search"]:not([class])` tiene estilos globales de formulario.
- **Contenido pintado con JS en páginas sin raíz propia**: `AdminLayout` pone en `.erp-content` la clase `pg-<slug>` (`/admin/usuarios` -> `pg-usuarios`). Esas páginas usan `<style is:global>` con todos los selectores prefijados por esa clase; un `<style>` scoped no le llega a nada creado con `innerHTML`.
- **Barras de filtros**: `.filter-bar` con `<label class="ff"><span>Etiqueta</span><input></label>`, `.ff--grow` para la búsqueda y `.filter-bar-actions` para Limpiar/Filtrar. Los inputs llevan una clase propia (ver el punto de inputs).
- **Sin colores hex ni em dashes en el admin**: celdas vacías con "-", rangos con guion simple, separadores con " · ". Excepciones de color: la vista previa de la etiqueta impresa y las muestras de grado de tueste.
- **Fechas de `audit_logs`** están en UTC sin zona: usar `parseDbDate()` de `src/lib/auditLabels.js` y mostrar en `America/Bogota`. Ese módulo también da los verbos y nombres de entidad para auditoría y actividad.
- **Menú por tareas**: grupos Ventas, Producción, Material Management, Finanzas, Clientes y contenido y Administración. Los seis registros por etapa van en el grupo plegable "Registros por etapa" (`<details>`, que se abre solo si la página actual está adentro). Una página nueva del panel entra al grupo de su tarea con el mismo nombre de su `<h1>`; ninguna página queda sin enlace en el menú.
- **Solo admin**: `ADMIN_ROLES` de `middleware.ts` y `ALLOWED_ROLES` de `AdminLayout` son `['admin']` y deben coincidir. Los ítems de otros roles (`data-roles`) salen con `hidden` desde el servidor para que no parpadeen. El código del rol caficultor se conserva, pero ese rol no entra al panel.
- **Celular**: debajo de 768 px los campos van a 16 px (con `!important` en `AdminLayout`, para que iOS no amplíe la página al enfocarlos) y `.btn`, `.btn-sm`, `.chip` y `.seg > button` a 44 px de alto. En el cajón del menú (debajo de 1024 px), los ítems y los botones de la barra miden 44 px. Una página no los achica.
- **Sesión**: `auth-refresh.js` va en el `<head>` del panel con `data-session-fetch`, así corre antes que los scripts de cada página. Las páginas llaman `fetch('/api/...')` normal: un 401 renueva la sesión y la llamada se repite una vez. Las renovaciones van de a una, también entre pestañas (Web Locks). La página no se oculta mientras carga (nada de `body { visibility: hidden }`): el middleware ya verificó la sesión.
- **Accesibilidad del layout**: enlace "Saltar al contenido" a `#contenido`, `aria-expanded` en el botón del menú y en el de usuario, Escape cierra el menú o el desplegable y devuelve el foco, `aria-current="page"` en el ítem activo e íconos decorativos con `aria-hidden`.

### 3.13 Checkout y confirmación de pago (Wompi): reglas no negociables

- **El estado "pagado" lo pone el servidor a partir de Wompi**, nunca la redirección del navegador: por el webhook o por la conciliación (`POST /api/orders/:ref/verify-payment`, que le pregunta a Wompi). La confirmación (`public/assets/js/confirmacion.js` y `src/pages/en/confirmation.astro`) vuelve a consultar el pedido cada 3 s durante un minuto mientras siga `pending_payment` y dispara la conciliación en el camino; al agotarse explica que llegará un correo.
- **Dos pasarelas, un interruptor**: `activePaymentProvider()` (`server/utils/paymentProvider.js`) decide entre ePayco y Wompi con `PAYMENT_PROVIDER`. El navegador nunca elige la pasarela. Toda función nueva de pagos debe servir para las dos.
- **ePayco: el cuerpo de la confirmación no es prueba de pago.** Su firma no cubre el estado. El estado se lee siempre con `fetchVerifiedTransaction()` (`server/services/epayco.js`), que además descarta transacciones de prueba en producción.
- **Toda transacción de la pasarela pasa por `applyPaymentTransaction()`** (`server/services/orderPayments.js`); ePayco se normaliza antes a la forma de Wompi. Los cambios de estado son `UPDATE` condicionales y los efectos (cupón, stock, alerta, correo) son reanudables. No escribir `status = 'paid'` por otro camino ni descontar stock fuera de `deductStockForOrder()`.
- **El webhook responde 500 si algo falla**, para que Wompi reintente. No tragarse errores de inventario ahí.
- **Una sola URL de eventos por pasarela**: los webhooks de pedidos y de suscripciones se delegan entre sí lo que no reconocen. La confirmación de ePayco es `/api/orders/epayco/confirmation` para pedidos y suscripciones.
- **Cada suscripción se cobra con la pasarela con la que registró su tarjeta** (`subscriptions.payment_provider`; vacío = Wompi).
- **El cliente paga lo que vio**: el checkout manda `expectedTotal` y el servidor responde 409 `TOTAL_CHANGED` si su cálculo difiere. No quitar esa comparación al tocar precios, cupones o envío.
- **Trabajo posterior a la respuesta** (correo, ntfy, geocodificación): con `runInBackground()` de `server/utils/background.js`, nunca una promesa suelta.
- **El carrito se vacía solo cuando el pedido queda pagado** (o al confirmar un contraentrega). Ni el widget ni la redirección a Wompi lo vacían antes. Si el widget devuelve `DECLINED`, `ERROR` o `VOIDED`, el cliente se queda en el checkout con su carrito.
- **Un error de red no es un rechazo**: se muestra el estado "No pudimos verificar su pedido" (`stateUnknown`) con botón de reintentar, nunca "Su pago fue rechazado".
- **Escapar los datos del pedido** (nombres de producto, datos del cliente) antes de pintarlos con `innerHTML`.
- **Checkout en tres pasos en una sola página** (`src/components/commerce/CheckoutView.astro`): 1 Datos (productos y comprador), 2 Envío (dirección y costo cotizado), 3 Pago (revisión y pasarela). Cada paso valida antes de avanzar y el pago revisa de nuevo los dos primeros. Los pasos se marcan con hash (`#datos`, `#envio`, `#pago`; en inglés `#details`, `#delivery`, `#payment`) y se navega con `navigate()` de `astro:transitions/client`: el router de Astro vuelve a montar la página ante un `popstate` sin hash de la misma URL y se pierden los datos escritos. No cambiar a `history.pushState` sin hash. Diseño: una columna con barra fija hasta 1023 px, dos columnas desde 1024; los pares de campos se acomodan con `auto-fit` (mínimo 15rem por campo), no con breakpoints. Una recarga en `#envio` o `#pago` vuelve al paso 1 y deja la URL en `#datos` (no sin hash: ir atrás desde una entrada sin hash también vuelve a montar la página).

### 3.14 Canal MercadoLibre y centralizador de stock: reglas no negociables

El inventario del sitio es la fuente de verdad; MercadoLibre es un canal (`server/services/mlStock.js`, panel en `/admin/mercadolibre`).

- **Todo cambio de stock llama `scheduleStockSync([productId, ...])`** después de guardar (pedidos web, movimientos, entradas, variantes, ventas externas, activar/desactivar). Nunca lanza ni bloquea; si ML falla, el vínculo queda `pending_push = 1` con el error a la vista y el cron lo reintenta. Una ruta nueva que mueva stock sin llamarlo deja a ML desfasado.
- **Antes de borrar un producto o variante**, `retireListings()` pone sus publicaciones en 0. Borrar sin eso deja a ML vendiendo algo que ya no existe.
- **Las ventas de ML entran solo por `applyMlOrderStock()`** (webhook, sync manual y cron). Es idempotente por `ml_order_stock`; no descontar stock de ML por otro camino.
- **Llamadas a la API de ML siempre con `mlApi()`** (`server/services/mlAuth.js`): pone el token vigente, lo renueva y reintenta. No usar `fetch` con `ML_ACCESS_TOKEN` directo: ese token vence a las 6 horas.
- **Los tokens de ML no salen del servidor**: viven cifrados en `ml_oauth`. Cambiar `ML_TOKEN_SECRET` (o `JWT_SECRET` si no existe) obliga a reconectar.
- **Productos con variantes activas se vinculan por variante.** Publicaciones Full (`logistic_type = 'fulfillment'`) no se envían ni descuentan.
- **El cron es GitHub Actions** (`.github/workflows/mercadolibre-sync.yml`), no Vercel Cron. El panel no debe afirmar que algo corre si no hay evidencia (secreto configurado, último sync).

### 3.15 Asistente con IA del panel: reglas no negociables

Caja "Pregunte o busque algo" en `/admin` (`src/components/asistente/`), API en `server/routes/asistente.js`, lógica en `server/services/asistente/`. Plan y decisiones del dueño: `docs/plan-asistente.md`.

- **Ninguna escritura se ejecuta sola.** Toda acción vive en `server/services/asistente/escrituras/` con `preparar` (arma la tarjeta leyendo la base, no escribe) y `ejecutar` (vuelve a preparar y escribe con la condición del estado en el `UPDATE`). La tarjeta la arma el servidor, nunca el modelo.
- **El rol manda dos veces**: cada herramienta declara `roles`; el modelo solo recibe las del rol, y `validarLlamada()` lo vuelve a comprobar al ejecutar y al aprobar, con el rol leído de la base. El caficultor solo consulta sus fincas (`mi_finca`) y el buscador.
- **Herramientas de lectura: columnas nombradas, límite de filas, dinero ya sumado** con `dinero()` (`{ valor, moneda, texto }`) y fechas en hora de Colombia. Nunca correo, teléfono, documento ni dirección: la prueba `lecturas.test.js` siembra esos datos y falla si salen. Texto escrito por clientes va dentro de `escritoPorTerceros` con `deTercero()`.
- **Una herramienta nueva necesita** su entrada en `ARGUMENTOS` de `lecturas.test.js` (la prueba de "lectura no escribe" exige cubrirlas todas) y su etiqueta en `ETIQUETA_PASO` (`src/lib/asistente-texto.ts`).
- **Gasto**: una fila de `asistente_consumo` por llamada al modelo, antes de seguir. Topes diarios (equipo y persona) en `asistente_topes`, editables por el admin; si no se pueden leer, el asistente no llama al modelo (falla cerrado).
- **El historial de la conversación es solo por anexión** (bloques de thinking incluidos). Para pintar se reconstruye con `turnosDe()`; no se guarda una segunda copia.
- **Modelo simulado** (`ASISTENTE_MODELO_FALSO=1`) para Vitest y Playwright (`npm run test:e2e:asistente`); se ignora en producción. La prueba con el modelo real se corre a mano y con permiso de Mike, nunca en CI.
- **Pantalla solo con nodos y `textContent`**; enlaces solo si pasan `rutaSegura()`.
- **Glosario** (`server/services/asistente/glosario.js`): términos del café para todos y reglas del negocio solo para el admin. Las cifras salen de las constantes del código (envío, suscripción, contraentrega); si cambia una regla, se revisa el glosario. Solo hechos verificables en el repo.

### 3.16 App de ingreso de productos con IA (`/admin/ingreso`)

PWA aparte (solo admin) para dar de alta cafés y accesorios: foto de la ficha o del empaque, PDF, texto o dictado, o a mano. Página `src/pages/admin/ingreso.astro`, interfaz en `src/components/ingreso/`, API en `server/routes/ingreso.js`, lógica en `server/services/ingreso/`, manifest `public/ingreso.webmanifest` y service worker `public/ingreso-sw.js`.

- **Una llamada al modelo por ficha**, sin chat ni herramientas: `beta.messages.create()` con salida JSON fija (`esquemas.js`, cabecera `structured-outputs-2025-12-15`), Sonnet 5.5 (`MODELO` del asistente), esfuerzo `low`. No convertirla en agente ni sumar llamadas. No vuelva a `messages.parse()`: lanza su error antes de que se registre el gasto.
- **Orden al recibir la respuesta**: primero se registra el consumo, después se revisa `stop_reason` (`refusal` 422, `max_tokens` 502) y al final se valida el JSON con el mismo esquema. Una respuesta cortada o ilegible también se cobró y cuenta para el tope.
- **Listas cerradas** en `listas.js` (departamentos, procesos, tueste, tipos de accesorio): las usa el esquema de la IA y el formulario del celular. Dato que no está en la ficha va en null; los dudosos se marcan "Revisar".
- **Textos de tienda sin notas de cata ni puntaje SCA** mientras `SHOW_CUPPING` esté apagado (regla en `prompt.js`): las notas y el puntaje se guardan en sus campos. Si se enciende la bandera, revisar el prompt.
- **Lo determinista va en código, no en el modelo**: rangos, slug, id, origen, margen, validación (`normalizar.js`) y la búsqueda de productos parecidos (`productos.js`).
- **Gasto**: comparte `asistente_consumo` y los topes diarios del asistente (falla cerrado). La foto se reduce en el celular a 1.568 px (`imagen.js`); del PDF con texto se manda solo el texto (sin las marcas de página de pdf-parse: `pageJoiner: ''`; el umbral cuenta letras y números); la misma ficha no se paga dos veces.
- **Tope de fotos por día**: 30 lecturas con foto al día (hora de Colombia) para toda la empresa, `INGRESO_FOTOS_POR_DIA` para cambiarlo. Cuenta cada llamada al modelo con una foto (cámara o imagen subida), también las que salen mal; no cuentan los PDF, el texto, "Redactar con IA" ni las fotos que salen de la caché. Se cuentan en `asistente_consumo` por el id `ingreso:imagen:<huella>` (`estadoDeFotos()` en `lector.js`), sin tabla nueva. `/estado` devuelve `fotos: { usadas, limite, restantes }`; el celular muestra cuántas quedan, apaga la cámara y deja subir solo PDF cuando se acaban, y el servidor responde 429.
- **Caché** (`ingreso_analisis`): guarda la lectura cruda del modelo, no el borrador, y se normaliza al leerla. La clave (`claveDeCache`) junta la huella SHA-256 del material con la versión de lo que se le pide al modelo (modelo, prompt, esquema e instrucción): si cambia el prompt o el esquema, las fichas se vuelven a leer. Las filas viejas no se usan.
- **Nada se guarda sin revisión ni se publica sin foto**: la app no carga fotos, así que el producto nuevo siempre queda oculto (`validarProducto` fuerza `is_active = 0` sin `image_url` https, porque la tienda no tiene imagen de respaldo). Se publica desde Productos del panel (`/admin/productos`) al ponerle la foto. El precio debe ser mayor que cero.
- **Productos parecidos**: si hay uno, se ofrece sumar unidades (`/reabastecer`, con movimiento de inventario y sync a MercadoLibre) en vez de crear un duplicado. Si ese producto tiene presentaciones activas (`product_variants`), la tienda vende por presentación y sumarle al producto no pondría nada a la venta: el servidor responde 409 y el celular lleva al panel.
- **Lo que se guarda es lo que se vio**: la descripción del café se guarda tal como se revisó (el detalle del proceso sirve para redactar y no se pega al texto). En accesorios, modelo, capacidad y material que el texto no mencione se agregan al final, y el celular lo muestra debajo de la descripción antes de guardar (`frasePendiente`, módulo compartido con el servidor). "Redactar con IA" reescribe los textos, pero los nombres solo los llena si están vacíos.
- **Ficha técnica en `products`**: `variety`, `altitude_min`, `altitude_max`, `producer`, `farm`, `sca_score`, `brand`, `description_en` (migración `add_ingreso_productos.js`). Las columnas `farm` y `producer` no se muestran en el sitio público mientras `SHOW_TRACEABILITY` esté apagado, pero los textos redactados pueden nombrar la finca: revíselos antes de publicar.
- **En la tienda**: las fichas públicas usan la variedad y el puntaje del lote si lo hay y, si no, los del producto; la ficha en inglés usa `description_en` cuando no hay texto fijo en `en-copy.ts`; la meta descripción en español sale de `meta_description`. Las consultas pasan por `sqlFichaTecnica()` y `tieneFichaTecnica()` (`src/lib/products.server.ts`), que comprueban que las columnas existan: si la migración no corrió, la tienda sigue como antes en vez de fallar.
- **Celular**: títulos en Inter, como el resto de la app (sin serifas). Al cambiar de pantalla el foco va al título para que el lector de pantalla anuncie dónde quedó la persona; la espera de la lectura se anuncia con `role="status"`.
- **Presentación y avisos (compartidos con la app de registro)**: ver 3.16.1. Antes de crear, un modal resume nombre, precio, unidades y margen; los datos que faltan se marcan en su campo con un aviso arriba y el foco en el primero; "Redactar con IA" ofrece "Deshacer" en el aviso; un borrador retomado tras recargar se avisa y se descarta con un modal.
- **Pruebas**: Vitest (`server/services/ingreso/__tests__/`, `server/routes/__tests__/ingreso.integration.test.js`, `src/lib/__tests__/fichaTecnica.test.ts`) y Playwright en celular simulado con el modelo simulado (`npm run test:e2e:ingreso`). `forzarRespuesta()` de `falso.js` simula respuestas cortadas, ilegibles o rechazadas. La prueba sin clave vacía `ANTHROPIC_API_KEY` antes de apagar el modelo simulado: el `.env` local tiene la clave real y ninguna prueba debe llamar a la API.

### 3.16.1 Apps de celular del panel: temática y avisos (`/admin/ingreso` y `/admin/registrar`)

Las dos PWA usan la temática del sitio y un kit común en `src/components/pwa/`. Un cambio de aspecto se hace ahí, no en cada app.

- **Fondo**: `<body class="has-paper">` (grano y moteado de `styles.css`) y `<AppBackdrop />` (rama de cafeto grabada, fija detrás del contenido, se oculta con alto contraste). El papel va en `<html>`: si el `<body>` lleva fondo, tapa el grano y la rama.
- **Tokens**: `src/styles/pwa.css` define los `--rg-*` sobre los del sitio (espresso, caramelo, lino, kraft, hoja, cereza). Nada de hex en los módulos CSS de las apps. Títulos en Inter: `pwa.css` anula la Fraunces que `styles.css` pone en `h1`-`h4`. El color de la barra del navegador va por la prop `themeColor` de `Head.astro` y en los manifests (`#f6f1ea`).
- **Ninguna respuesta nativa del navegador**: nada de `alert()`, `confirm()`, `prompt()`, globos de validación, `<select>`, `<datalist>` ni `<input type="date">`. En su lugar, de `src/components/pwa/`: `Avisos.jsx` (`<Avisos>` arriba de la app, `useAvisos().avisar({ tono, titulo, texto, accion, duracion })`, `<Modal>` sobre `<dialog>` como hoja en celular y tarjeta en escritorio, `<Confirmar>` y `<Girando>`), `Selectores.jsx` (`<Selector>` con buscador sin tildes y `<Calendario>` con `max`) e `Ilustraciones.jsx` (dibujos de línea, `GranoCargando` y `Sello`). Lo único que sigue siendo del sistema es el selector de archivos, el permiso del micrófono y el aviso de instalación de Android: el navegador no deja reemplazarlos.
- **Dónde va cada mensaje**: error de un campo, junto al campo (`aria-invalid`, `aria-describedby`); resultado de una acción, en un aviso (los errores con "Reintentar" o "Deshacer" cuando aplique); decisión que no se puede deshacer o sesión vencida, en un modal; con un modal abierto, el error va dentro del modal (los avisos quedan debajo de la capa del `<dialog>`). Sin conexión y conexión recuperada los avisa `<Avisos>` solo.
- **Registro**: el asistente avisa al retomar un registro a medias (con "Empezar de cero") y al cerrarlo con avance ("Su avance quedó guardado"); la fecha "Otra fecha" abre el calendario propio; un error al guardar sale en un aviso con "Reintentar" y la sesión vencida abre un modal con "Ingresar de nuevo".
- **Movimiento**: entradas en cascada, sello y chulo que se dibujan en el cierre; todo se apaga con `prefers-reduced-motion`. Con esa preferencia `styles.css` acorta toda animación a 0,01 ms con `!important`: nada puede depender del fin de una animación para seguir (el aviso se cierra con un temporizador, no con su barra) y los giros de carga quedan quietos. Los `scrollIntoView` del script deciden `smooth` o `auto` según la preferencia, porque la opción del script le gana al CSS.
- **Colores forzados** (alto contraste de Windows): el sistema quita fondos y sombras. Cada módulo tiene su bloque `@media (forced-colors: active)`: lo que se distinguía solo por el fondo (botones oscuros, avisos, hojas, tarjetas) lleva borde, y lo elegido (opción, día del calendario, sección activa, forma de pago, avance) usa `Highlight` con `forced-color-adjust: none`. Un componente nuevo que marque su estado solo con fondo o sombra necesita su línea ahí.
- **Pruebas**: `npm run test:e2e:ingreso` y `npm run test:e2e:registro` (celular simulado, base temporal). La de registro cubre el recorrido de llegada con el calendario, el aviso con "Reintentar" sin lotes repetidos, el modal de sesión vencida, el avance guardado y retomado, y que el aviso no se cierre al instante con movimiento reducido.

### 3.16.2 Facturas de proveedor en la app de ingreso

Desde el inicio de `/admin/ingreso`, "Factura de proveedor" suma varios productos de una vez y deja la factura en Finanzas. Interfaz en `src/components/ingreso/Factura.jsx`, lectura en `lector.js` y `facturaXml.js`, reglas puras en `normalizarFactura.js` (las importa también el celular) y registro en `facturas.js`.

- **El XML o el .zip de la factura electrónica se leen sin IA** (`facturaXml.js`): son la fuente exacta y no cuestan. No mandarlos al modelo. El lector rechaza `DOCTYPE` y `ENTITY` y limita el .zip (6 MB descomprimidos, 60 archivos). Foto y PDF usan una sola llamada al modelo con `FacturaProveedor` de `esquemas.js`, por `leerConIa()`, con los mismos topes de gasto y de fotos que la ficha.
- **Caché aparte**: `ingreso_facturas_analisis` (el CHECK de `ingreso_analisis` solo admite café y accesorio). La clave de caché de la ficha no se toca al cambiar la factura.
- **Costo sin IVA**: el costo del producto es el subtotal de sus líneas sin IVA dividido por las unidades que entran a la tienda (que pueden ser distintas de las facturadas, por cajas o paquetes). El total con IVA es lo que queda por pagar.
- **Una sola transacción** en `guardarFactura()`: proveedor en `product_suppliers` (por NIT sin dígito de verificación, o nuevo), `purchase_invoices` en `confirmada` con `amount_due` igual al total, sus líneas, unidades sumadas con movimiento `entrada` y costo en `products` y `product_supplier_prices`. La sincronización con MercadoLibre y la auditoría van después de confirmar.
- **No se registra dos veces**: misma factura es mismo proveedor y número normalizado, o mismo CUFE, en una factura no cancelada. El celular lo avisa al leer y el servidor responde 409.
- **Productos con presentaciones** (`product_variants` activas): no reciben unidades sueltas (409); la línea se marca "no es inventario" y las unidades se suman por presentación en Productos del panel.
- **Producto nuevo desde una línea**: se crea al momento, oculto y con 0 unidades, con el costo de la línea fijo en el formulario. Las unidades llegan al registrar la factura. Si la factura no se registra, ese producto queda oculto y sin unidades.
- **Líneas sin inventario** (fletes, servicios): quedan en la factura de compra sin `product_id`. El celular sugiere "no es inventario" cuando la descripción lo parece y no hay producto candidato.
- **Pruebas**: `factura.test.js`, `ingreso.factura.integration.test.js` y `tests/e2e/ingreso/factura.spec.js`. `__tests__/facturaDian.js` arma facturas DIAN de prueba (también `AttachedDocument` y .zip).

### 3.17 Mega menú de la navbar (prototipo en `/prototipo-navbar`)

Paneles de ancho completo bajo Tienda, Cacao, Suscripción, Regalos y Blog, con tres niveles de motion según el equipo. Todavía no está en el header real: vive en `src/components/megamenu/MegaMenu.astro`, que se monta en la página de prueba `src/pages/prototipo-navbar.astro` (noindex) y engancha los enlaces del `Header.astro` existente.

- **Niveles**: `alto` (granos en canvas que se apartan y coreografía con GSAP, `src/scripts/megamenu/alto.ts`), `medio` (mismo panel con transiciones CSS, `menu.ts`) y `basico` (la navbar de siempre: no descarga nada más que el arranque). La decisión es pura y con tests en `src/lib/navTier.ts`: señales del navegador (movimiento reducido, táctil, ancho < 1025, ahorro de datos, red, núcleos, memoria), medición de fotogramas en la primera visita (solo baja) y guardia en vivo que baja de alto a medio tras dos aperturas lentas. Se guarda 7 días en `localStorage` (`dy-nav-tier`). `?motion=alto|medio|basico` fuerza un nivel durante la sesión.
- **Fail-open**: los paneles van en un `<template>`; solo medio y alto los clonan (ahí empiezan a cargar sus imágenes). Si algo falla, queda la navbar actual.
- **Datos reales**: `src/lib/navData.server.ts` (productos activos y últimos artículos, caché de 5 min en memoria). Las ideas de regalo salen de `giftIdeas()` en `src/lib/navMenu.ts` mientras no haya kits activos.
- **Cuenta**: `GET /api/account/nav-summary` (en `server/routes/account.js`, `Cache-Control: private, no-store`) devuelve nombre, último pedido, suscripción activa o en pausa y 3 favoritos. Se pide solo con sesión.
- **Sin serifas**: el menú usa solo `--font-body` (Inter), nunca `--font-display`. La jerarquía va con peso, tamaño y color.
- **Sin trazabilidad ni notas de cata** en los paneles (`SHOW_TRACEABILITY` sigue apagado); íconos con `Icon.astro`; textos con "usted".
- **Medios de pago**: el texto del panel sale de la pasarela activa en el servidor (`activePaymentProvider()` y `codEnabled()`, como el pie), nunca escrito a mano: con ePayco no hay Nequi y con Wompi no hay Efecty.
- **Calendario de Suscripción**: lo decide `calendarPlan()` en `src/lib/navMenu.ts`. Un cobro vencido no proyecta fechas (el servidor fija el siguiente desde el día en que cobra) y nunca se muestra una lista vacía.
- **Rendimiento en el alto**: no deje oyentes fijos en `gsap.ticker` (GSAP no duerme su ticker mientras tenga oyentes); la guardia se engancha solo mientras mide y una medición nueva cancela la anterior. Los granos del header actual se quitan con `display: none` (transparentes seguían costando estilos en cada fotograma).
- **View Transitions**: el arranque se invalida en `astro:before-swap`; todo `await` del arranque comprueba que la página siga siendo la misma antes de enganchar nada al header persistente.
- **Pruebas**: `src/lib/__tests__/navTier.test.ts`, `navBeans.test.ts`, `navMenu.test.ts` y `server/routes/__tests__/account.navSummary.test.js`.

### 3.18 Superficies y texturas del sitio público

El fondo no es un color plano: es papel. Tokens en `:root` de `styles.css` y reglas en el bloque "Texturas de superficie" del mismo archivo. Prototipo de comparación en `/prototipo-fondos` (noindex, `?v=actual|f1|f2`).

- **Superficies**: `--paper` (crema, el fondo), `--linen` (secciones secundarias), `--kraft-band` (bandas de pausa y cierres claros) y `--espresso` (momentos fuertes). Se derivan con `color-mix` de los tokens de marca: no agregue hex nuevos. Sobre `--linen` y `--kraft-band` el texto secundario va en `--coffee-700` y el texto chico de acento (eyebrows, enlaces, número de folio) en `--caramel-ink` (caramelo profundo con 20 % de espresso): con el grano encima, `--ink-muted` y `--caramel-deep` bajan de 4,5:1. El anillo de foco sobre kraft va en `--espresso` (el caramelo da 2,6:1).
- **Papel global**: `Layout.astro` pone `has-paper` en `<body>` y el grano va detrás de todo. Las opacidades (grano .07, manchas .035) están medidas para que `--ink-muted` quede en 4,5:1 contra las motas más oscuras: no las suba sin volver a medir. Un elemento translúcido (píldoras con `rgba(0,0,0,.05)`) deja ver el grano: su texto no puede ir en gris secundario. Una sección que repite el fondo crema debe quedar **transparente**: `background: var(--cream)` en una sección completa tapa el papel y se nota el parche. Las barras `sticky` sí conservan su fondo opaco.
- **Superficies opacas**: el contenedor lleva `tex-host` y adentro `<span class="tex tex--…" aria-hidden="true">`: `--grain` y `--mottle` (claras), `--grain-dark`, `--mottle-dark` y `--weave` (espresso), `--beans` (kraft) y `--stitch-top` / `--stitch-bottom` (puntada de costal). Todas son máscaras: el color sale de los tokens. El grano, el tejido, los granos y la puntada son SVG en línea; las manchas son una imagen de 128 px (`/assets/img/textures/mottle.png`), porque el SVG con `feTurbulence` a 640 px le costaba al celular 80 a 200 ms de primer pintado en cada página. No agregue texturas con `feTurbulence` grandes: rasterícelas.
- **Motivos** (con moderación, uno por sección y donde hay aire de verdad): la rama de cafeto (`src/components/textures/Engraving.astro`, geometría en `src/lib/engraving.ts`, sin JS en el cliente; va en línea en el HTML, así que usa `compactBranch()`, que une cada capa en un trazo y queda en memoria: la rama larga pesa 50 KB de HTML y la corta 31 KB, 13 y 9 KB con gzip, en vez de 285 KB) y `CostalStamp.astro` (sello con tinta gastada). El motivo va **después** del texto en el HTML (con `z-index: -1` queda detrás) para que el título se pinte sin esperar el dibujo. Envuélvalos en un `div` para posicionarlos: los estilos con alcance de una página no alcanzan la raíz de un componente hijo. No use la rama de cafeto en cacao (`PageHero motif={false}`).
- **Rama en una sección clara**: use `src/components/textures/SectionBranch.astro` (`side="right"` la rama larga, `side="left"` la corta, `wide` solo desde 1400 px, `fade="both"` si el borde de arriba tampoco coincide con un cambio de superficie). Trae el tamaño y la intensidad del prototipo aprobado: 46rem y 36rem con opacidad .2 y .17 desde 1440 px, el 51 % y el 40 % del ancho de la ventana entre 1024 y 1439 px, y las medidas del prototipo en tablet y celular. La capa va a sangre aunque la sección viva en el contenedor y solo se desvanece en el borde, para que el corte no se lea como error. La sección necesita `position: relative` e `isolation: isolate`. **No la achique, no la desvanezca desde la mitad ni la corra hacia afuera para despejar el texto**: así quedaba en puntas de hojas sueltas, y el usuario eligió la propuesta justamente por ese elemento (2026-12-22). Si cruza texto, mida el contraste con la tinta de la rama: al ocultar el texto para medir el fondo, congele antes el color de `.engr`, que pinta con `currentColor` (si no, la rama también desaparece y la medición sale limpia sin haberla medido). Con opacidad .2 los párrafos y subtítulos siguen en AA (la mayor caída medida fue de 0,22), pero una etiqueta de 11 px sobre la parte densa de la rama bajó a 3,5:1. Ahí la etiqueta lleva un fondo de papel con el borde difuminado, como un rótulo sobre un grabado (`.mf__labels span` del manifiesto), en vez de mover o achicar la rama.
- **Dónde están hoy**: rama en `PageHero` (derecha siempre; izquierda desde 1400 px si el título va centrado), en el manifiesto (derecha) y el newsletter (izquierda) de la portada, en las preguntas frecuentes de la portada EN (derecha) y en el estado vacío de kits de regalos (estilos propios con las mismas medidas, porque el panel no va a sangre); tejido y grano en `DarkHero` y el footer; banda kraft cosida en `CtaBand`; sello en los cierres oscuros de nosotros y mayoristas; lino en caficultores, ventajas de mayoristas, preguntas frecuentes de contacto, estante de cacao y "Así llega su regalo".
- **Folios** (`.folio`, `.folio--center`, `.folio--dark`): solo en páginas que se leen por capítulos (nosotros, mayoristas). En páginas de compra ya hay eyebrows. Llevan `aria-hidden="true"` (repiten el título que sigue) y van en Inter, como el sello: nada de serifas en piezas nuevas.
- **Alto contraste**: con `prefers-contrast: more` o `forced-colors` se ocultan texturas y motivos; quedan las superficies. Para eso el `div` que envuelve un motivo lleva también la clase `motif`.

---

### 3.19 Resumen del panel (`/api/dashboard`): reglas no negociables

- **Solo ventas pagadas**: la definición vive en `CHANNELS` de `server/routes/dashboard.js` y la usan `/summary` y `/kpis` (este último lo lee la app móvil). Tienda web: `paid`, `processing`, `shipped` y `delivered`; contraentrega nace en `processing` sin cobrar y cuenta solo entregada o marcada pagada a mano; solo pedidos en COP. MercadoLibre: `paid` y `partially_refunded`. Ventas externas: `completada`. Pendientes de pago, canceladas y reembolsadas no suman. Una métrica nueva de ingresos usa ese mismo `CHANNELS`, no un `SUM` suelto sobre una tabla.
- **Canales**: `channel=all|web|ml|external`. `sales.by_channel` trae el reparto; `by_status` agrupa los estados de los tres canales en `paid`, `partially_refunded`, `cod_pending`, `pending`, `cancelled`, `refunded` y `other`.
- **Producción**: existencias desde `storage_quants` (las mismas de "Qué sigue" y Ubicaciones), empaque desde `packaged_coffee`, cataciones `CUP-%` de `production_quality_checks` y la serie desde `coffee_harvests` y `roasted_coffee`. La tabla `lots` no alimenta el Resumen.
- **Fechas como parámetros**: `datetime('now', ?)` y `strftime(?, ...)`. Las fechas de cada tabla se normalizan con `datetime(col)` porque MercadoLibre guarda ISO con zona horaria.
- **Pruebas**: `server/routes/__tests__/dashboard.test.js` corre el SQL real contra SQLite en memoria. Un cambio en la definición actualiza esos datos de prueba.
- **Ventas en MercadoLibre** (`/admin/ventas`) es solo de ese canal y su título lo dice.

### 3.20 Seguimiento de despachos y recibido del cliente: reglas no negociables

Quién tiene cada pedido (DobleYo, la transportadora, el cliente), el correo de entregado, la confirmación de recibido y la página pública "Rastrea tu envío" (`/rastrea-tu-envio`, EN `/en/track`).

- **Reglas puras en `server/utils/shipmentJourney.js`**: etapas (`journeyStage`: preparing, label_created, in_transit, out_for_delivery, at_office, delivered, returned, cancelled), custodia (`custodyOf`: dobleyo, carrier, customer, review, returned), acciones (`receiptActions`) y lectura del número que escribe el cliente (`parseTrackingQuery`). Panel, Mi cuenta, página pública y correo las usan todas: no repita la lógica en el front. Reparto y oficina se detectan por el título del último evento de la transportadora; si una transportadora usa otros textos, se agregan a esas expresiones con su prueba.
- **Fechas**: SQLite guarda UTC sin zona y las transportadoras mandan hora de Colombia en formatos variados (`/Date(ms)/`, `dd/mm/aaaa`, `YYYY-MM-DD HH:MM`). Todo pasa por `toIsoDate()` (con `assumeUtc` para columnas de la base) antes de compararse u ordenarse; los eventos se ordenan con `sortEventsDesc()`, nunca como texto.
- **Privacidad de la consulta pública** (`GET /api/tracking/:code`): devuelve estado, transportadora, guía, ciudad de destino y movimientos. Nunca nombre, dirección, productos, valores ni la referencia del pedido cuando se busca por guía (la referencia abre `GET /api/orders/:ref`, que sí trae datos personales). Sin la clave del correo tampoco revela que el cliente reportó que no le llegó. Límite de 90 consultas por IP cada 15 minutos.
- **Responder si llegó** (`POST /api/tracking/receipt`): solo con la clave HMAC del enlace del correo (`server/utils/trackingLink.js`, secreto `RECEIPT_LINK_SECRET` o derivado de `JWT_SECRET`) o con la sesión del dueño. La referencia sola no basta: las antiguas tienen pocos bits aleatorios (DEBT-023). El enlace del correo abre la página y exige un clic, porque los antivirus abren los enlaces. "No me ha llegado" solo se ofrece con el envío entregado y dentro de 30 días (`RECEIPT_REPORT_WINDOW_DAYS`); el equipo lo registra sin ventana desde el detalle del envío (`PATCH /api/shipping/:id/receipt`). Confirmar deja el pedido en `delivered` aunque la transportadora no lo haya reportado. Un reporte de no recibido avisa por ntfy (`notifyReceiptProblem`).
- **Correo de entregado una sola vez**: toda ruta que marca un envío como entregado llama `notifyShipmentDelivered(id)` (webhooks, sondeo, cambio manual). El correo sale tras reclamar `delivery_email_sent_at` con un `UPDATE` condicional; si falla, la marca se libera y `runShippingMaintenance()` lo reintenta hasta 3 días (`retryDeliveredEmails`). No mande ese correo por otro camino. Si el pedido tiene un envío vigente (`orderHasLiveShipment`), marcar "Entregado" en Pedidos (`PATCH /api/orders/:ref/status`) o con el asistente no manda el correo de estado de entrega: el único es el de este módulo, que pide confirmar el recibido. Sin envío, Pedidos y el asistente siguen mandando el suyo.
- **Refresco desde Mi cuenta**: `GET /api/orders/mine` llama `refreshStaleShipmentsForOrders()` con el mismo criterio (hasta 3 envíos en curso, en paralelo, espera total máxima de 4 s). No agregue otra consulta a la transportadora por visita sin ese reclamo: cada visita consumiría una llamada.
- **Refresco desde la página pública**: si el dato tiene más de 10 minutos, la consulta reclama `tracking_updated_at` y llama a la transportadora una vez, esperando hasta 4 s. Por eso `tracking_updated_at` es "última consulta", no "último cambio": la página lo muestra así.
- **Front**: la página la arma `src/components/TrackShipment.astro` (sin `PageHero`, título en Inter) con `src/scripts/tracking/track.ts` (textos ES/EN, todo dato escapado, consulta cada 60 s solo con la pestaña visible y el envío sin terminar). La página usa tú en todo su texto, como su nombre; Mi cuenta y los correos siguen en usted. En Mi cuenta (ES y EN) las tarjetas de pedido se pintan con `innerHTML`, así que sus estilos van en un `<style is:global>` bajo `.orders-list`: un estilo con alcance no las alcanza.
- **Panel `/admin/envios`**: franja de custodia (`GET /api/shipping/custody-summary`), columna "En poder de", cadena de custodia en el detalle y pestaña "Entregas" (`GET /api/shipping/deliveries?filter=unconfirmed|not_received|confirmed`). No hay cierre automático: un entregado sin respuesta queda en "Sin confirmar" 60 días. Cada recuadro de la franja usa la misma ventana que el filtro al que lleva (sin confirmar 60 días, confirmados 30 días), para que el número coincida con las filas.
- **Compras de invitado en Mi cuenta**: un pedido queda a nombre del usuario solo si había sesión al pagar. `claimGuestOrders()` (`server/services/guestOrders.js`) pasa a la cuenta los pedidos confirmados (`paid`, `processing`, `shipped`, `delivered`, `refunded`) hechos con el mismo correo, sin distinguir mayúsculas, y solo si la cuenta tiene el correo verificado. Corre en `GET /api/orders/mine` y `GET /api/account/nav-summary`, lee antes de escribir y nunca lanza. No asocie por correo una cuenta sin verificar: pudo registrarse con un correo ajeno y vería el pedido, la dirección y el recibido de otra persona.
- **Referencias de pedido**: `isOrderReference()` (`shipmentJourney.js`) acepta `DY-<ms>-<hex>` (4 hex en los pedidos antiguos, 10 en los nuevos) y `SUBC-<base36>-<hex>` de los cobros de suscripción, que también se despachan. El buscador y `POST /api/tracking/receipt` usan esa misma función: no valide referencias con otra regex.
- **Límite de peticiones**: los limitadores de `server/routes/tracking.js` usan el `keyGenerator` por defecto de express-rate-limit (IP con `trust proxy` 1). Regla para todo el proyecto en la sección 9, punto 7.
- **Esquema**: `idx_shipments_receipt` no va en `db/schema.sql`. El esquema base corre antes que las migraciones y, sobre una tabla `shipments` anterior, ese índice fallaría y cortaría el resto del archivo; lo crea `add_shipment_receipt.js` después de agregar las columnas.
- **Entrega manual**: `PATCH /api/shipping/:id/status` con `delivered` pasa por el aviso aunque el pedido ya estuviera entregado (el cliente confirmó antes o se marcó en Pedidos), igual que el sondeo, para que el envío tenga su fecha de entrega.
- **Pruebas**: `server/utils/__tests__/shipmentJourney.test.js`, `trackingLink.test.js`, `server/services/__tests__/shipmentTracking.test.js` y `server/routes/__tests__/tracking.test.js` (privacidad y permisos).

### 3.21 Rendimiento del sitio público y View Transitions: reglas no negociables

Con el ClientRouter, todo lo que corre entre `astro:before-swap` y `astro:page-load` (y el montaje de motion que cuelga de él) pasa antes de que arranque la transición: mientras tanto la pantalla queda congelada en la página anterior. Medido en diciembre de 2026, ahí estaba casi todo el congelamiento al navegar.

- **Sin lecturas de layout al cambiar de página.** En `astro:after-swap` y `astro:page-load` la página nueva está entera sin calcular: un `offsetHeight`, `getBoundingClientRect` o `getComputedStyle` obliga a calcular estilo y layout de todo el documento, y si después se escribe algo se paga otra vez. Las medidas que se necesiten en cada página salen de un `ResizeObserver` (así lo hace `layout.js` con la barra y el header).
- **No escribir variables en `<html>` si no cambian.** Una variable en la raíz invalida el estilo de toda la página. `layout.js` solo pone `--nav-top` en línea cuando la barra está a medio irse; en reposo vale el CSS.
- **Motion: solo la primera pantalla se monta antes de pintar.** Una pieza que vive entera en una sección se registra con su selector (`registerPiece(pieza, '[data-x]')`); una pieza que toca varias zonas difiere las de abajo con `later(el, fn)` (como `sections.ts`, `gifts.ts`, `accessories.ts` y `home/grids.ts`). Lo diferido se arma al acercarse con el scroll o cuando el navegador queda libre, siempre después de la transición. Lo que ya se ve se monta en el acto, para que su estado inicial entre en la primera pintura y no parpadee. Trabajo caro que no cambia la primera pintura (WebGL, descarga del video del hero) va con `whenIdle(fn)`.
- **Nada por cuadro con `gsap.set`** (crea un tween nuevo cada vez): `gsap.quickSetter` o `quickTo`, y escribir solo si el valor cambió. Nada de `requestAnimationFrame` permanente: un cuadro por evento (los granos del header calculan un cuadro por movimiento del mouse y solo existen con mouse y desde 1025 px).
- **Bucles infinitos (`repeat: -1`) solo dentro de `loopWhileVisible`**, también los de un solo tween (cursor de afiliados, etiqueta de regalos).
- **Precarga de páginas: `src/scripts/prefetch.ts`, no la de Astro** (`prefetch: false` en `astro.config.mjs`). El ClientRouter enciende solo el prefetch de Astro (`<link rel="prefetch">` al pasar el mouse), pero con `max-age=0, must-revalidate` el router volvía a pedir la página al hacer clic: dos pedidos por navegación (dos ejecuciones en las páginas SSR) sin ganar tiempo, y en celular la precarga salía después del clic. La propia pide la página una vez (80 ms de hover o foco, o un toque quieto 60 ms; deslizar no pide nada), la guarda en memoria 15 s para una sola navegación y se la entrega al router en `astro:before-preparation`. Nunca precarga `/admin`, `/api`, enlaces con `download`, `target` ajeno, `data-astro-reload` o `data-astro-prefetch="false"`. Un enlace con efectos al pedirlo (GET que cambia algo) lleva `data-astro-prefetch="false"`.
- **Fuentes con respaldo medido.** Fraunces llega con `font-display: swap`; el respaldo (`'Fraunces Fallback'` y sus variantes en `styles.css`) tiene `size-adjust` y métricas iguales a Fraunces para que los títulos no cambien de renglón al llegar la fuente (sin eso, CLS de hasta 0,15). No precargar las fuentes con `<link rel="preload">`: probado, retrasa la primera pintura en celular entre 300 y 430 ms. Si cambia la fuente o el peso de los títulos, volver a medir el ancho con los títulos reales (en Chromium; Brave limita las fuentes del sistema y mide mal).
- **Scripts de terceros solo cuando se usan.** El SDK de Google (GSI) se pide al abrir el modal de acceso (`loadGsi()` en `AuthModal.astro`), no en cada página: costaba de 115 a 210 ms de hilo principal en cada carga en celular.
- **Contenido que pinta el script desde el navegador** (carrito y checkout leen el carrito guardado) reserva alto mínimo para que el pie no salte al aparecer (CLS).
- **Cómo medir**: compilar en una copia aparte (compilar en el repo deja el dev server con 504) y probar en Chrome con GPU real (`--enable-gpu --use-angle=vulkan`). Chrome sin cabeza y sin GPU pinta por software (SwiftShader) e infla el pintado varias veces: con él, el hover del header parecía congelar la página y con GPU su cuadro más largo era de 50 ms.

### 3.22 Material Management: reglas no negociables

Grupo del menú del panel (en el lugar del antiguo "Inventario y bodega") donde se ve y se maneja el inventario: Existencias (`/admin/inventario`), Movimientos, Traslados, Pérdidas y averías, Conteo cíclico, Ubicaciones, Lotes, Productos e Ingreso de productos. Es funcionalidad, no protagonista: no entra al Resumen ni compite con Qué sigue. Lectura en `/api/materials` (`server/routes/materials.js`, `server/services/materialService.js`), solo admin; etiquetas y reglas puras en `server/utils/materials.js`, que importan el servidor y las páginas. Los scripts de las páginas comparten `src/scripts/materiales/comun.ts`.

- **Tres libros, ninguno nuevo.** Café a granel en kg, con ubicación: `storage_movements` + `storage_quants` (reglas de 3.6). Productos de tienda en unidades, sin ubicación: `products.stock_quantity` o la suma de `product_variants.stock_quantity` si tiene presentaciones activas, con historial en `inventory_movements`. Insumos de empaque: `packaging_supplies` + `packaging_supply_movements`. El antiguo `InventarioApp.jsx` (leía `lots` con umbrales inventados) se eliminó.
- **Solo cifras que salen de los libros**: kg, unidades, bultos, fechas y días. Nada de porcentajes, valores, rotación ni umbrales propios. "Atrasado" usa los plazos de Qué sigue (`MAQUILA_LATE_DAYS` y `ROASTED_UNPLACED_LATE_DAYS` de `workflowService.js`) y "bajo el mínimo" el `min_stock` de cada producto o insumo. `stock_reserved` no se muestra: nada lo escribe.
- **En proceso** es lo que salió de la bodega y no ha vuelto: `roasting_batches` en `in_roasting` (el verde ya se descontó al enviarlo) y `roasted_coffee` en `ready_for_storage` (recibido de la maquila, sin ubicar). No se suma a la existencia de bodega.
- **Traslados solo para café a granel**, por `POST /api/storage/transfers` (no hay ruta propia). Los productos de tienda no tienen ubicación.
- **Bajas** (`POST /api/materials/write-offs`, `writeOff()`): motivo de la lista cerrada `WRITE_OFF_REASONS` ("Otro" exige nota de 5 caracteres o más) y nada se borra. Granel: `postMovement()` de tipo `issue` con `reason_code` `writeoff:<motivo>` y `source_table` `material_writeoff`. Producto: `inventory_movements` `merma` con `reference` `BAJA:<motivo>`, descuento guardado (`WHERE stock_quantity = <antes>`) y `scheduleStockSync()` (3.14); si tiene presentaciones, la baja va a una presentación (409 sin ella). Insumo: `packaging_supply_movements` `salida` con `source_table` `material_writeoff`. Todas aceptan `client_op_id` (o `movementUid`) para reintentos y llaman `logAudit('write_off')` fuera de la transacción. La página muestra un resumen y pide confirmar antes de enviar.
- **Movimientos de los tres libros en una consulta** (`MOVEMENT_SQL` en `materialService.js`, columnas normalizadas). El tipo (entrada, salida, traslado, ajuste, baja, conteo) lo decide `KIND_SQL` en `materials.js`: una baja de granel es un `issue` con prefijo `writeoff:`. Un tipo o motivo nuevo se agrega ahí, en `MOVEMENT_KIND_LABEL` y en `bulkReasonLabel()`, nunca en la página. Los filtros por día van en hora de Bogotá (la base guarda UTC).
- **Estilos** en `src/styles/materiales.css`, globales y acotados a `.mm` (el contenido se pinta con `innerHTML`). La grilla `.mm` usa `minmax(0, 1fr)` y `.table-wrapper` lleva `position: relative`: sin lo segundo, un `.sr-only` de una celda (posición absoluta) escapa del recorte del desplazamiento y Chrome en el celular ensancha toda la página. Celdas en una línea salvo `td.mm-wrap` (notas y motivos).
- **Respuesta en cada acción**: toda carga atenúa su tabla (`setBusy`, `aria-busy`) y usa `latestOnly()` para que una respuesta vieja no pise una búsqueda nueva; "Actualizar" pasa por `refreshWith()` (se bloquea con "Actualizando…" y deja la hora); un botón que envía se bloquea con "Registrando…" hasta la respuesta; los errores van junto al campo o en `.mm-alert`, nunca con `alert()`. `api()` de `comun.ts` devuelve mensajes en español sin conexión, con sesión vencida (401) o sin permiso (403): el texto de `fetch` ("Failed to fetch") nunca llega a la pantalla.
- **Hover**: `styles.css` del sitio público también carga en el panel y su `.btn:hover` suma una sombra; en el apartado los botones deshabilitados la anulan (`.mm .btn:disabled`).
- **Pruebas**: `server/utils/__tests__/materials.test.js`, `server/routes/__tests__/materials.integration.test.js`, `src/scripts/materiales/__tests__/comun.test.ts` y Playwright en escritorio, tableta (820 px) y celular con la base temporal (`npm run test:e2e:materiales`): recorridos completos, filtros, respuestas fuera de orden, paginación, errores de red y del servidor simulados con `page.route`, hover en escritorio y que en ningún tamaño se salga nada del ancho.

## 4. SEO — Reglas Obligatorias

Todo agente que cree o modifique páginas DEBE cumplir:

1. **Un solo `<h1>` por página** con keyword principal.
2. **Meta description** única por página (120-160 chars).
3. **Title tag** único (50-60 chars), formato: `"Página — DobleYo Café"`.
4. **Canonical URL**: `<link rel="canonical" href="https://dobleyo.cafe/path" />`.
5. **Open Graph tags**: `og:title`, `og:description`, `og:image`, `og:url`, `og:type`.
6. **Imágenes**: `alt` descriptivo, formato WebP preferido, `loading="lazy"`, `srcset` para responsive.
7. **Heading hierarchy**: `h1 > h2 > h3` — sin saltos (no h1 → h3).
8. **Structured data**: JSON-LD para productos (`Product`), organización (`Organization`), breadcrumbs (`BreadcrumbList`).
9. **`hreflang`**: En todas las páginas con versión en otro idioma.
10. **URLs**: Limpias, lowercase, con guiones (`/envios-devoluciones`, no `/Envios_Devoluciones`).
11. **`robots` meta**: `noindex, nofollow` en admin/app. `index, follow` en públicas.

---

## 5. Accesibilidad — Reglas Obligatorias

1. **Contraste**: Ratio mínimo 4.5:1 para texto normal, 3:1 para texto grande (WCAG AA).
2. **Focus indicators**: Visible en todos los elementos interactivos (`:focus-visible`).
3. **Alt text**: Todas las imágenes. Decorativas: `alt=""` con `role="presentation"`.
4. **ARIA labels**: En iconos sin texto, modales, menús desplegables.
5. **Skip to content**: Link oculto al inicio de cada página.
6. **Keyboard navigation**: Todo funcional sin mouse (Tab, Enter, Escape, Arrow keys).
7. **`prefers-reduced-motion`**: Respetar preferencia del usuario, deshabilitar animaciones.

---

## 6. Seguridad — Reglas Obligatorias

1. **SQL**: Siempre parametrizado (`?`). Nunca interpolación de strings en queries.
2. **XSS**: Escapar output dinámico en HTML. Astro lo hace por defecto; en los scripts del cliente usar `esc()` de `src/lib/html.ts` (y `safeUrl()` para un `href` o `src` de fuente externa). Los scripts de `public/` sin empaquetar usan su `escapeHtml()` local.
3. **CSRF**: Tokens CSRF en formularios de estado mutante (POST, PUT, DELETE).
4. **Auth tokens**: Solo en HttpOnly cookies. Nunca en localStorage ni en body de respuesta JSON.
5. **Secrets**: Nunca hardcodear. Siempre `process.env.VARIABLE`.
6. **Input validation**: `express-validator` en toda ruta con input del usuario.
7. **Rate limiting**: En endpoints de auth, webhooks, y formularios públicos. Nunca `keyGenerator: ipKeyGenerator`: express-rate-limit 8 le pasa la petición, no la IP, y el límite no cuenta nada (DEBT-028); sin `keyGenerator` la librería ya usa `ipKeyGenerator(req.ip)`. Un `keyGenerator` propio llama `ipKeyGenerator(req.ip)` (como `ingreso.js` y `asistente.js`). Login, registro y refresh cuentan solo los fallos (`skipSuccessfulRequests`). El global (600 cada 15 min en `/api`) y `apiLimiter` no cuentan webhooks ni sesiones de admin (`isAdminSession`, que verifica la firma del JWT): el equipo comparte la IP de la oficina y el panel hace muchas llamadas. El contador vive en memoria de cada instancia. `server/middleware/__tests__/rateLimit.test.js` falla si alguien vuelve a pasar `ipKeyGenerator` directo.
8. **Dependencies**: `npm audit` antes de cada release. No publicar con vulnerabilidades críticas.
9. **Login social**: solo se crea o vincula una cuenta por correo si el proveedor lo da por verificado (`email_verified`). Sin eso, buscar únicamente por `google_id` / `apple_id`.
10. **Alcance del caficultor**: toda ruta que ese rol pueda usar filtra por dueño del lote con `assertLotAccess()` / `filterRowsByLotAccess()` (`server/middleware/farmAuth.js`). Si una ruta no filtra, va solo para admin. Borrar historia del pipeline es solo admin.
11. **Errores 5xx**: el detalle (`err.message`, stack) va al log con `logger.error`; al cliente, un mensaje genérico. Los errores de negocio se lanzan con `status` (4xx) y ese sí se muestra.
12. **Logs**: `server/logger.js` redacta cookies, `Authorization`, `x-cron-secret`, firmas de webhook y `?token=`/`?secret=`. Los secretos de cron van por cabecera, nunca por query string.
13. **Datos en `<script>`**: JSON embebido con `set:html` se escapa (`.replace(/</g, "\\u003c")`) para que un `</script>` en un dato no cierre la etiqueta.
14. **Acceso de admin**: los administradores solo entran con GitHub en `/admin/login`. Las cuentas autorizadas van por id numérico en `ADMIN_GITHUB_ACCOUNTS` (`server/routes/auth.js`); agregar o quitar un admin es cambiar esa lista. `/login`, `/google` y `/apple` rechazan el rol admin con `ADMIN_GITHUB_ONLY`. Nunca devolver sesión antes de validar el `state` de OAuth.
15. **Panel `/admin/*` cerrado en el servidor**: `middleware.ts` (raíz, routing middleware de Vercel) verifica el JWT de la cookie `auth_token` con `JWT_SECRET` antes de entregar cualquier HTML del panel. Sin sesión va a `/admin/login`, que queda abierta, igual que la API. El chequeo de cliente de `AdminLayout` se mantiene como segunda capa. En `astro dev` el middleware no corre. Una página con el sistema visual del ERP que deba ser pública va fuera de `/admin` con `<AdminLayout publico>` (sin menú ni sesión), como `/iteraciones`, y se agrega al bloque de CSP del admin en `vercel.json` si usa scripts inline. `robots.txt` no lista rutas privadas: anunciarlas no protege nada.

---

## 7. Mobile-First — Reglas Obligatorias

1. **CSS base**: Para viewport 320px. Expandir con `@media (min-width: ...)`.
2. **Touch targets**: Mínimo 44px × 44px para botones, links, inputs.
3. **No horizontal scroll**: Verificar en 320px, 375px, 414px.
4. **Viewport**: `<meta name="viewport" content="width=device-width, initial-scale=1">`.
5. **Safe areas**: `padding: env(safe-area-inset-top)` en header para dispositivos con notch.
6. **Imágenes**: Responsive con `srcset` y `sizes`. Max-width: 100%.
7. **Fuentes**: Mínimo 16px para body text (evita zoom automático en iOS).
8. **Formularios**: Input types correctos (`type="email"`, `type="tel"`, `inputmode="numeric"`).
9. **Testing**: Verificar en Chrome DevTools con: iPhone SE (375px), iPhone 14 (390px), Pixel 7 (412px), iPad (768px).

---

## 8. Internacionalización (i18n)

- **Archivos de traducciones**: `src/i18n/es.json`, `src/i18n/en.json`.
- **Función helper**: `t('key.subkey')` retorna el string localizado.
- **URLs**: Español en raíz (`/tienda`), Inglés en `/en/` (`/en/shop`).
- **`<html lang="...">`**: Dinámico según el idioma de la página.
- **Moneda**: COP en los dos idiomas (`src/lib/money.ts`: `$72.000` en español, `$72,000 COP` en inglés). `products.price_usd` ya no se usa en la tienda.
- **Sitio en inglés**: público angloparlante que vive en Colombia, sin B2B. La voz es directa y práctica, no de folleto. Solo se entrega en Colombia, pero el sitio no dice que no hay envíos al exterior: habla de entregas en Colombia y ya. Textos de carrito, checkout, drawer, login y cookies en `src/i18n/ui.ts` (la clave es el texto en español); datos de BD sin traducción en `src/data/en-copy.ts` (lo que no esté ahí no se muestra).
- **Fechas**: `Intl.DateTimeFormat` con locale correcto.
- **Contenido nuevo**: Siempre crear en ambos idiomas.

### Variedad de español — Español Colombia (es-CO)

Todo texto en español visible en la UI (etiquetas, mensajes de error, placeholders, toasts, textos vacíos, botones, descripciones) debe seguir el **español formal colombiano**:

- **Pronombre de tratamiento**: usar "usted" en contextos formales (mensajes del sistema, confirmaciones, errores). Usar "tú" solo en copy de marketing casual donde el tono así lo requiera. **Nunca usar voseo** (probá, tomá, querés, tenés, etc.).
- **Vocabulario**: evitar regionalismos argentinos, mexicanos o españoles. Preferir términos neutros de uso corriente en Colombia.
- **Tono**: formal y respetuoso en flujos transaccionales (checkout, errores, formularios). Cálido pero profesional en copy de marca.
- **Ejemplos de corrección**:
  | ❌ Incorrecto (voseo/arg.) | ✅ Correcto (es-CO formal) |
  |---|---|
  | Probá quitando filtros | Intente quitar algunos filtros |
  | Ingresá tu correo | Ingrese su correo |
  | Hacé clic aquí | Haga clic aquí |
  | ¿Querés continuar? | ¿Desea continuar? |

---

## 9. Documentación — Reglas para Agentes

### Al terminar cada tarea, el agente DEBE:

1. **Actualizar `CHANGELOG.md`**: Agregar entrada al inicio del archivo (la más reciente primero) con fecha, contexto y cambios.
2. **Actualizar `AGENTS.md`** (este archivo): Si la tarea introduce nuevas convenciones, patrones o estructura.
3. **Documentar en código**: JSDoc para funciones públicas, comentarios para lógica compleja.
4. **Registrar en `docs/`**: Si es un módulo nuevo, crear/actualizar documentación técnica relevante.

### Formato de registro en CHANGELOG:

```markdown
## [Fecha] — Fase X.Y: Nombre de la Tarea (Agente: [nombre])

### Archivos Creados
- `ruta/archivo.js` — Descripción breve

### Archivos Modificados
- `ruta/archivo.js` — Qué cambió y por qué

### Decisiones Técnicas
- Por qué se eligió X sobre Y

### Impacto
- Qué funcionalidad nueva/corregida aporta
```

---

## 10. Testing

- **Framework**: Vitest (compatible con Vite/Astro).
- **Test files**: Junto al archivo que prueban: `module.test.js` o en `__tests__/module.test.js`.
- **Coverage mínimo**: 60% en servicios, 80% en rutas de auth.
- **Naming**: `describe('Module Name', () => { it('should do X when Y', ...) })`.
- **E2E**: Playwright para flujos críticos (compra, login, admin CRUD).

---

## 10.1 Datos de DEMO / Seed

Para exponer la plataforma en vivo existe un seed **idempotente** que puebla todos los módulos del sitio.

- **Script**: `server/migrations/seed_demo.js` — ejecutar con `node server/migrations/seed_demo.js`.
- **Idempotente**: se puede correr varias veces sin duplicar (usa `INSERT OR IGNORE` y guardas por clave natural). Verificado contra la BD viva, no contra `schema.sql`.
- **Cobertura**: usuarios (con login real), caficultores, cosechas y lotes, variantes/reseñas/newsletter, ventas MercadoLibre con geocoordenadas (mapa de calor), pedidos e-commerce, ventas por canales externos, demanda (`demand_records`), CRM B2B, producción (estaciones/equipos/perfiles/BOMs/órdenes), movimientos de inventario y finanzas (plan de cuentas, facturas, pagos, gastos).

### Credenciales de demo

- **Contraseña de los usuarios demo**: definida en `DEMO_PASSWORD` de `server/migrations/seed_demo.js`. No escribirla aquí: el repositorio es público. Las 3 cuentas demo con rol admin quedaron bloqueadas en la BD (2026-11-05). Antes de correr el seed sobre producción, revisar si crearía cuentas nuevas con esa clave.
- Todos los usuarios demo usan el dominio `@demo.dobleyo.cafe`. Ejemplos por rol:

| Rol | Email | Notas |
|---|---|---|
| Admin / operario | `operario.tueste@demo.dobleyo.cafe` | Bloqueada en la BD desde 2026-11-05 |
| Caficultor (aprobado) | `caficultor.huila@demo.dobleyo.cafe` | Finca El Paraíso, Huila |
| Caficultor (pendiente) | `caficultor.cauca@demo.dobleyo.cafe` | Muestra flujo de aprobación |
| Cliente | `cliente.andrea@demo.dobleyo.cafe` | Pedidos e-commerce asociados |
| Cliente B2B | `compras.cafebar@demo.dobleyo.cafe` | Owner de cuentas CRM |

> ⚠️ Estos usuarios son **solo para entornos de demo/desarrollo**. No usar en producción real con datos sensibles.

---

## 11. Deployment & CI/CD

- **Platform**: Vercel (Astro SSR + Serverless Functions).
- **Branches**: `main` (producción), `develop` (staging), feature branches (`feat/xxx`).
- **Commits**: Conventional Commits (`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `chore:`).
- **PR checks**: Lint → Type check → Tests → Build → Lighthouse CI.
- **Environment variables**: Documentar toda variable nueva en `.env.example`.
- **Secrets**: Solo en Vercel Environment Variables. Nunca en código.

---

## 12. Bugs Conocidos y Deuda Técnica

| ID | Severidad | Descripción | Estado |
|---|---|---|---|
| BUG-001 | 🔴 Crítico | Módulo production usa CommonJS (`require`) en proyecto ESM | ✅ Resuelto Fase 1 |
| BUG-002 | 🔴 Crítico | `api/index.js` no monta productionRouter, emailRouter, contactRouter, caficultorRouter, audit endpoints | ✅ Resuelto Fase 1 |
| BUG-003 | 🔴 Crítico | 3 fuentes de datos de productos desincronizadas (products.ts, index.astro hardcoded, mobile.astro hardcoded) | Pendiente Fase 1 |
| BUG-004 | 🟡 Mayor | `/en/` hereda `<html lang="es">` de Layout.astro | ✅ Resuelto Fase 9 |
| BUG-005 | 🟡 Mayor | Error CSS en styles.css — llave `}` extra | ✅ Resuelto Fase 1 |
| BUG-006 | 🟡 Mayor | Checkout no funcional — sin pasarela de pagos, sin órdenes | ✅ Resuelto Fase 4 |
| BUG-007 | 🟠 Moderado | store.js es in-memory Map — órdenes se pierden al reiniciar | ✅ Resuelto Fase 4 |
| BUG-008 | 🟠 Moderado | Formulario de contacto solo hace console.log | ✅ Resuelto Fase 4 |
| BUG-009 | 🟠 Moderado | Newsletter del footer sin handler de submit | ✅ Resuelto Fase 1 |
| BUG-010 | 🟠 Moderado | Links legales apuntan a `#` | ✅ Resuelto Fase 3 |
| BUG-011 | 🟠 Moderado | CSP deshabilitado en Helmet | ✅ Resuelto Fase 11 |
| BUG-012 | 🟠 Moderado | Auth mixto: HttpOnly cookies + localStorage adminToken | ✅ Resuelto Fase 1 |
| DEBT-001 | 🟡 | README dice PostgreSQL pero código usa MySQL — migrar a PG | ✅ Resuelto Fase 11 |
| DEBT-002 | 🟡 | Breakpoints CSS inconsistentes (700, 768, 900, 980px) | ✅ Resuelto Fase 2 |
| DEBT-003 | 🟡 | Página mobile separada con UA sniffing — eliminar | ✅ Resuelto Fase 2 |
| DEBT-004 | 🟡 | Trazabilidad usa datos hardcodeados, no BD | ✅ Resuelto Fase 5 |
| DEBT-005 | 🟡 | Esquema contable (35+ tablas) sin rutas/servicios implementados | ✅ Resuelto Fase 6 |
| DEBT-006 | 🟡 | admin.html legacy coexiste con páginas Astro admin/ | ✅ Resuelto Fase 10 |
| DEBT-007 | 🟡 | Zero tests automatizados | ✅ Resuelto Fase 12 |
| DEBT-008 | 🟡 | Scripts de setup/seed/migraciones usan MySQL (mysql2, ?, AUTO_INCREMENT) | ✅ Resuelto Post-Fase 12 |
| DEBT-009 | 🟡 | `MIPAQUETE_PAYMENT_TYPE_COD` (server/services/mipaquete.js) es un valor por confirmar en sandbox antes de habilitar contraentrega en producción — el 101 documentado por Mipaquete es pago anticipado | Pendiente |
| DEBT-010 | 🟠 | `POST /api/shipping/refresh-all` dependía de que un admin abriera `/admin/envios`: sin polling programado, el fin de semana sin abrir el panel dejaba clientes sin actualización | ✅ Resuelto: `POST /api/shipping/cron-refresh-all` (auth `CRON_SECRET`). Desde 2026-12-23 lo dispara la tarea programada de Vercel `shipping-maintenance` (`vercel.json`, cada 30 min, costo autorizado por el usuario); `.github/workflows/shipping-refresh.yml` queda de respaldo porque GitHub corría de 2 a 5 veces al día |
| DEBT-012 | 🟠 | La máquina de estados (`lotStateMachine.js`) trata el lote como un todo: tras un envío a maquila, el café verde que quede en bodega ya no se puede enviar (409). El flujo guiado lo advierte al enviar menos que el total y lo muestra en la ficha del lote | Pendiente |
| DEBT-013 | 🟡 | `npx expo export` falla en `apps/mobile`: `expo-router` está en `apps/mobile/node_modules` y `babel-preset-expo` en la raíz, así que el preset no activa el plugin que reemplaza `EXPO_ROUTER_APP_ROOT`. Revisar el hoisting de dependencias del workspace | Pendiente |
| DEBT-011 | 🟠 | Sin control de inventario en el flujo de e-commerce: ni `POST /api/orders` ni el despacho verificaban o descontaban stock | ✅ Resuelto — validación en `POST /api/orders` + descuento directo al confirmarse el pago (`deductStockForOrder`)/reposición al cancelar (`replenishStockForOrder`). Sin reserva: riesgo de sobreventa entre creación y pago aceptado para este catálogo |
| DEBT-014 | 🟡 | Integración Interrapidísimo (`server/services/interrapidisimo.js`) escrita sobre el documento B2B de 2022: validar en pruebas (stgwww3) el método del token, rutas, nombres de campos, ids de estado y cómo se fija el valor a recaudar en contraentrega antes de usar en producción | Pendiente |
| DEBT-019 | 🟡 | Integración Envia.com (`server/services/envia.js`) escrita sobre docs.envia.com (oct 2026). Validar en sandbox antes de producción: la forma de la respuesta de `/ship/generaltrack/` (la doc no la publica; se asume `data[]` con `statusId` y `eventHistory`), el número de confirmación de `/ship/pickup/`, los slugs de `ENVIA_CARRIERS` y el recaudo contraentrega (`cash_on_delivery`). Desde 2026-11-09 el checkout también cotiza con Envia (`server/services/checkoutShipping.js`): confirmar en sandbox que la comisión de recaudo llegue en `cashOnDeliveryCommission`. Desde 2026-12-01 la guía manda barrio e indicaciones en `destination.district` y `destination.reference`: confirmar que salgan impresos en el rótulo | Pendiente |
| DEBT-015 | 🟡 | `server/migrations/seed_demo.js` no corre sobre una base nueva: `caficultor_applications` en `db/schema.sql` usa `region`/`hectares`/`description` pero el seed inserta `farm_location`/`farm_size_hectares`/`motivation`, y luego falla una FK al insertar `lots`. Solo funciona sobre la base viva | Pendiente |
| DEBT-016 | 🟡 | `src/pages/admin/lotes-entregados.astro` (menú del caficultor) muestra tres lotes de ejemplo fijos en el script (`lotesEjemplo`). No existe un endpoint que devuelva los lotes de un caficultor; hay que crearlo (con filtro por `req.user.id`) y conectar la página | Pendiente |
| DEBT-017 | 🟠 | CSP pública: scripts en línea corregidos (2026-11-05, ver CHANGELOG). Falta validar en un despliegue real el checkout Wompi y el login con Google. `/tostar` (sin enlaces entrantes) no hidrata sus islas React porque el arranque de Astro va en línea: decidir si se elimina | Pendiente |
| DEBT-018 | 🟡 | `script-src` con `'unsafe-inline'` en la CSP principal: quitarlo exige migrar los scripts en línea y los `onclick=` a `addEventListener` (o hashing de Astro) | Pendiente |
| DEBT-019 | 🟡 | `server/routes/devtools.js` usa `SET FOREIGN_KEY_CHECKS` (MySQL); en SQLite es `PRAGMA foreign_keys`. Solo desarrollo, bloqueado en producción | Pendiente |
| DEBT-020 | 🟢 | `public/assets/img/og-default.jpg` es un recorte de 1024×576, no una pieza OG de marca de 1200×630. Se reemplaza el archivo sin tocar código | Pendiente |
| DEBT-021 | 🔴 | Migración a astro 7 y @astrojs/vercel 11 (avisos críticos/altos de `define:vars` y `x-astro-path`) | ✅ Resuelto 2026-11-05 |
| DEBT-022 | 🟠 | `labels.js` y `storage.js` (`operators`) siguen abiertos al caficultor sin filtrar por lote: decidir si se filtran con `farmAuth` o pasan a solo admin | Pendiente |
| DEBT-023 | 🟡 | Hallazgos bajos de la revisión OWASP (2026-10-19): el registro revela si el correo existe, baja del boletín por `?email=` sin token, reseñas públicas sin límite de largo, jsQR sin SRI, Markdown del blog sin sanitizar, backup de BD sin reautenticación, referencia de pedido con 16 bits aleatorios | Pendiente |
| DEBT-024 | 🟠 | Pasaporte (`PA`) en checkout y `/admin/envios`: (1) confirmar qué transportadoras están activas en producción, porque si solo está Interrapidísimo un pedido con pasaporte se puede pagar pero no despachar desde el panel; (2) pedir al asesor de Interrapidísimo el código de pasaporte para `tipoDocumento` y quitar el bloqueo de `POST /api/shipping/create` en `server/routes/shipping.js`; (3) probar en sandbox que Envia.com acepte letras en `identificationNumber` | Pendiente |
| DEBT-025 | 🟡 | `POST /api/auth/refresh`: dentro del minuto de gracia tras rotar el refresh token, una renovación concurrente responde 403 y borra las cookies, lo que cierra la sesión. Desde 2026-12-22 `auth-refresh.js` serializa las renovaciones entre pestañas con Web Locks, pero el servidor sigue igual: en la gracia debería responder sin borrar las cookies | Pendiente |
| DEBT-026 | 🟡 | La pestaña "Estancados" de `/admin/envios` mide el tiempo desde `tracking_updated_at`, que se actualiza en cada sondeo aunque el estado no cambie (y también con cada visita a "Rastrea tu envío"): casi nunca detecta un envío quieto. Debería medir desde el último evento o desde el último cambio de `status` | Pendiente |
| DEBT-027 | 🟡 | `src/pages/cuenta.astro` y `src/pages/en/account.astro`: favoritos, direcciones, suscripciones, estados vacíos y `.link-btn` se pintan con `innerHTML` pero sus estilos son con alcance (`[data-astro-cid-…]`), así que salen sin estilo. Pedidos se corrigió el 2026-12-22 con un bloque global bajo `.orders-list`; falta lo demás con el mismo patrón | Pendiente |
| DEBT-028 | 🔴 | Límites de peticiones apagados: `server/middleware/rateLimit.js` (login, registro, refresh, API, correo de cuenta, checkout y global), el de contraentrega en `server/routes/orders.js` y el del webhook en `server/routes/shipping.js` pasan `ipKeyGenerator` directo como `keyGenerator`. express-rate-limit 8 lo llama con la petición, no con la IP, y ninguna petición se cuenta (comprobado el 2026-12-22: 5 de 5 pasan con tope 3). Arreglo: quitar `keyGenerator` (el de la librería ya usa `ipKeyGenerator(req.ip)`). Se quitó en todos (también el de verificación de pago, el de cotización del checkout y el del webhook de MercadoLibre) y se ajustaron los topes antes de activarlos (sección 9, punto 7) | ✅ Resuelto 2026-12-22 |

---

## 13. Plan de Fases (Referencia Rápida)

| Fase | Nombre | Estado |
|---|---|---|
| 0 | Fundamentos documentales y gobernanza IA | ✅ En progreso |
| 1 | Estabilización, bug fixes, migración PostgreSQL | ✅ Completo |
| 2 | Diseño mobile-first y armonía visual | ✅ Completo |
| 3 | Normativa colombiana y compliance legal | ✅ Completo |
| 4 | Sistema de órdenes y pasarelas de pago | ✅ Completo |
| 5 | Trazabilidad completa y QR | ✅ Completo |
| 6 | Módulo de finanzas de producción | ✅ Completo |
| 7 | Landing pages de fincas y caficultores | ✅ Completo |
| 8 | Mapa de calor de ventas | ✅ Completo |
| 9 | Internacionalización (i18n) y versión USA | ✅ Completo |
| 10 | Panel de administración profesional | ✅ Completo |
| 11 | SEO, auditoría de seguridad y BD | ✅ Completo |
| 12 | CI/CD, testing y deployment | ✅ Completo |
