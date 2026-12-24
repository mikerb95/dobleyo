# CLAUDE.md — Instrucciones Específicas para Claude

> Contexto y reglas para interactuar con el proyecto DobleYo Café.  
> Lee primero `AGENTS.md` para convenciones generales. Este archivo contiene directivas específicas para Claude.

---

## Contexto del Proyecto

**DobleYo Café** es una plataforma de comercio electrónico de café de especialidad colombiano con módulos de:
- **Tienda online** (B2C Colombia en español e inglés + mayoristas en español)  
- **Trazabilidad** del grano: finca → cosecha → tostión → empaque → venta, con QR en empaque
- **Producción**: gestión de órdenes de producción, lotes de tueste, control de calidad (cupping SCA)
- **Finanzas**: contabilidad de doble partida, costeo de producción, facturación
- **Admin/ERP**: panel de administración con inventario, usuarios, fincas, mapa de calor de ventas
- **Integración MercadoLibre**: sync de órdenes, tracking de envíos, datos de ventas

---

## Stack Tecnológico

| Capa | Tecnología | Notas |
|---|---|---|
| **Frontend SSR** | Astro 7 + `@astrojs/vercel` | Genera HTML estático + SSR en rutas dinámicas |
| **UI interactiva** | React 19 | Solo para componentes que necesitan estado/interactividad |
| **Estilos** | CSS custom (`public/assets/css/styles.css`) | Variables CSS en `:root`, mobile-first |
| **Backend API** | Express 4.19 | Montado en `server/index.js` (standalone) y `api/index.js` (Vercel) |
| **Base de datos** | Turso (libSQL/SQLite) | Driver: `@libsql/client` |
| **Auth** | JWT (access 15min + refresh 7d) | HttpOnly cookies. Roles: admin, client, provider, caficultor |
| **Email** | Resend | Templates HTML para verificación, confirmación de orden, contacto |
| **Mapas** | Leaflet + leaflet.heat | Heatmap de ventas en admin |
| **Deploy** | Vercel | Astro SSR + Serverless Functions para API |
| **Dominio** | `dobleyo.cafe`, `en.dobleyo.cafe` | Subdomain routing en vercel.json |

---

## Archivos Clave — Mapa de Navegación

### Entrada y Configuración
| Archivo | Propósito |
|---|---|
| `package.json` | Dependencias, scripts, engines (Node 24.x), `"type": "module"` |
| `astro.config.mjs` | Astro + React + Vercel adapter |
| `vercel.json` | Rewrites: subdomain EN, API catch-all → `api/index.js` |
| `.env.example` | Variables de entorno requeridas |

### Base de Datos
| Archivo | Propósito |
|---|---|
| `server/db.js` | Cliente Turso/libSQL — `query()`, `getClient()`, `withTransaction()` |
| `db/schema.sql` | Schema completo (~1082 líneas, 35+ tablas). FUENTE DE VERDAD del modelo de datos |
| `db/seed_data.sql` | Datos semilla para desarrollo |
| `server/migrations/*.js` | Migraciones incrementales |

### Backend (Express)
| Archivo | Propósito |
|---|---|
| `server/index.js` | Express standalone (268 líneas). Monta TODOS los routers + audit/debug/health endpoints |
| `api/index.js` | Express para Vercel serverless. ⚠️ NO monta todos los routers — VERIFICAR PARIDAD |
| `server/routes/auth.js` | Auth completo: register, login, refresh, logout, me, verify, caficultor status. Login exige correo verificado a cuentas creadas desde `EMAIL_VERIFICATION_REQUIRED_SINCE` |
| `server/routes/coffee.js` | Pipeline de café: harvest → storage → roasting → retrieval → packaging → sale |
| `server/routes/production.js` | Router padre que monta sub-routers de `production/` |
| `server/routes/production/*.js` | Sub-routers de producción (ESM) |
| `server/routes/inventory.js` | CRUD de productos, movimientos, proveedores |
| `server/routes/mercadolibre.js` | OAuth (`/oauth/*`), sync/cron/webhook de órdenes, centralizador (`/stock/*`), ventas, heatmap y `/status` real |
| `server/routes/labels.js` | Sistema de etiquetas/QR |
| `server/routes/stock.js` | Disponible público (variantes y reservas) y ajustes de stock con movimiento; cada ajuste se propaga a ML |
| `server/routes/tracking.js` | API pública de "Rastrea tu envío" (`GET /api/tracking/:code`, sin datos personales) y recibido del cliente (`POST /api/tracking/receipt`, con la clave del correo o la sesión del dueño). Reglas en AGENTS.md 3.20 |
| `server/services/shipmentTracking.js` | Consulta pública con refresco a la transportadora, correo de entregado una sola vez (con reintento), recibido, resumen de envío para Mi cuenta y conteos de custodia del panel |
| `server/utils/shipmentJourney.js` | Reglas puras del seguimiento: etapas, custodia (quién lo tiene), acciones de recibido, fechas de transportadoras y lectura del número de guía o pedido |
| `server/utils/trackingLink.js` | Clave HMAC del enlace "Confirmar que lo recibí" y URLs de `/rastrea-tu-envio` y `en.dobleyo.cafe/track` |
| `server/services/email.js` | Servicio de email con Resend y templates HTML |
| `server/services/mercadolibre.js` | Servicio ML: órdenes (search, detalle, envío), geocoding, persistencia en `sales_tracking`. Al sincronizar aplica las órdenes al stock |
| `server/services/mlAuth.js` | OAuth con ML: tokens cifrados en `ml_oauth`, renovación automática y `mlApi()` (único cliente de la API de ML) |
| `server/services/mlStock.js` | Centralizador de stock sitio ↔ ML: vínculos (`ml_listings`), envío de `available_quantity`, descuento idempotente de ventas ML (`ml_order_stock`), `scheduleStockSync()` y `retireListings()` |
| `server/services/epayco.js` | ePayco: sesiones del Smart Checkout v2, firma y consulta de transacciones (`fetchVerifiedTransaction`), cobros con tarjeta tokenizada |
| `server/utils/paymentProvider.js` | `activePaymentProvider()`: pasarela activa (`PAYMENT_PROVIDER=epayco\|wompi`). Lo importan servidor y frontmatter |
| `server/services/orderPayments.js` | Pago e inventario de pedidos: `applyPaymentTransaction()` (webhooks de Wompi y ePayco, conciliación), descuento/reposición de stock atómicos, correo de confirmación, `reconcilePendingPayments()` |
| `server/utils/background.js` | `runInBackground()`: tareas posteriores a la respuesta con `waitUntil` |
| `server/services/guestOrders.js` | `claimGuestOrders()`: pasa a la cuenta verificada los pedidos hechos como invitado con el mismo correo (Mi cuenta y menú de la cuenta). `hasAccountSql()` para los correos de pedido. Reglas en AGENTS.md 3.20 |
| `server/services/audit.js` | Logging de auditoría a tabla `audit_logs` |
| `server/services/costService.js` | Costeo del pipeline: registro de costos, costo/kg por etapa, insumos de empaque |
| `server/services/accountingService.js` | Asientos de partida doble (borrador) de los costos de producción |
| `server/routes/costs.js` | API de costeo e insumos (`/api/costs`). Solo admin |
| `server/routes/products.js` | Catálogo público: listado, detalle, `GET /search`, `GET /search/suggest` (facetas y más pedidos del buscador del header) y reseñas. Las rutas `/search*` van antes que `/:id` |
| `server/utils/reviews.js` | `reviewAggregateSql(alias)`: agregados de reseñas aprobadas, compartido Express + SSR |
| `server/routes/asistente.js` | API del asistente con IA del panel (`/api/asistente`): preguntar y decidir por SSE, buscador sin IA, recientes, topes. Plan en `docs/plan-asistente.md` |
| `server/services/asistente/` | Bucle propio que pausa para aprobar, herramientas de lectura por rol, escrituras con `preparar`/`ejecutar`, topes de gasto y auditoría |
| `server/routes/ingreso.js` | API de la app de ingreso (`/api/ingreso`): leer la ficha o la factura con IA, productos parecidos, crear producto (siempre oculto sin foto), sumar unidades y registrar facturas de proveedor (`/factura`). Solo admin |
| `server/services/ingreso/` | Lector de fichas y facturas (una llamada a Claude con salida JSON fija, gasto registrado antes de validar, caché versionada), normalización compartida con el celular y productos parecidos. Reglas en AGENTS.md 3.16 |
| `server/services/ingreso/facturaXml.js`, `normalizarFactura.js`, `facturas.js` | Factura de proveedor: lectura del XML o .zip de la DIAN sin IA, reglas puras compartidas con el celular y registro en una transacción (inventario, costo sin IVA y factura por pagar en Finanzas). Reglas en AGENTS.md 3.16.2 |
| `server/routes/materials.js` | API de Material Management (`/api/materials`): resumen, existencias por material, en proceso, movimientos unidos y bajas (`POST /write-offs`). Solo admin |
| `server/services/materialService.js` | Lecturas de los tres libros de inventario (granel, productos, insumos), `MOVEMENT_SQL` y `writeOff()`. Reglas en AGENTS.md 3.22 |
| `server/utils/materials.js` | Reglas puras compartidas con las páginas: motivos de baja, tipos de movimiento (`KIND_SQL`), etiquetas y `validateWriteOff()` |

### Frontend — Páginas Públicas
| Archivo | Propósito |
|---|---|
| `src/pages/index.astro` | Homepage con hero video, productos featured |
| `src/pages/tienda.astro` | Tienda: mostrador (`ShopHero`) y catálogo con filtros (`src/components/shop/Catalog.astro`, compartido con `/en/shop`). Lee de la BD con respaldo en `src/data/products.ts`. Reglas en AGENTS.md 3.9 |
| `src/pages/cart.astro` | Carrito (localStorage via `cart.js`) |
| `src/pages/checkout.astro` | Checkout en tres pasos en la misma página (Datos, Envío, Pago; ver AGENTS.md 3.13) con ePayco o Wompi según `PAYMENT_PROVIDER` (pago como usuario registrado o invitado). Con `DECLINED`/`ERROR`/`VOIDED` conserva el carrito. El envío se cotiza con Envia.com al elegir la ciudad (`POST /api/shipping/checkout-quote`, `server/services/checkoutShipping.js`); municipios y DANE en `server/utils/coLocations.js` |
| `src/pages/confirmacion.astro` | Confirmación del pedido; la lógica (reintentos hasta que el webhook marque pagado, estado `stateUnknown`) está en `public/assets/js/confirmacion.js`. EN: `src/pages/en/confirmation.astro` |
| `src/pages/trazabilidad.astro` | Scanner QR + búsqueda manual de lotes |
| `src/pages/cacao.astro` | Línea de cacao (categoría `cacao`) + sección de maquila. Solo ES |
| `src/pages/buscar.astro` | Resultados de búsqueda del catálogo (`noindex`). Versión EN en `src/pages/en/search.astro` |
| `src/pages/rastrea-tu-envio.astro` | "Rastrea tu envío" por guía o número de pedido (EN: `src/pages/en/track.astro`). Cuerpo en `src/components/TrackShipment.astro` y lógica en `src/scripts/tracking/track.ts` |
| `src/pages/en/verify-email.astro`, `forgot-password.astro`, `reset-password.astro`, `unsubscribe.astro` | Páginas en inglés de los enlaces de los correos de cuenta y del boletín (las de español: `verify-email`, `recuperar-contrasena`, `restablecer-contrasena`, `desuscribirse`). Comparten scripts con las de español. Reglas en AGENTS.md 3.11 |
| `src/pages/en/index.astro` | Portada en inglés para angloparlantes que viven en Colombia (propia, no espeja la portada en español) |
| `src/components/commerce/` | `CartView` y `CheckoutView`: carrito y checkout compartidos ES/EN. Textos en inglés en `src/i18n/ui.ts` |
| `src/pages/contacto.astro` | Formulario de contacto |
| `src/pages/blog.astro` | Blog con portada del artículo más reciente. Solo en español: en inglés `/blog` redirige a `/guides` |
| `src/pages/guias.astro`, `partners.astro`, `afiliados.astro`, `accesorios.astro`, `regalos.astro`, `suscripcion.astro` | Páginas de compra y contenido con motion (ES/EN), armadas con `src/components/shop/` |

### Frontend — Admin
| Archivo | Propósito |
|---|---|
| `src/pages/admin/index.astro` | Resumen: caja del asistente con IA (`src/components/asistente/`) sobre el dashboard |
| `src/pages/admin/inventario.astro` | **Existencias** (Material Management): café a granel por lote y ubicación, en proceso (en la tostadora y recibido sin ubicar), productos de tienda e insumos de empaque. Reglas en AGENTS.md 3.22 |
| `src/pages/admin/movimientos.astro` | Movimientos de los tres libros de inventario con filtros por material, tipo, fechas y búsqueda |
| `src/pages/admin/traslados.astro` | Traslado de café a granel entre ubicaciones (`POST /api/storage/transfers`) |
| `src/pages/admin/perdidas.astro` | Pérdidas y averías: baja con motivo de café a granel, productos o insumos, con revisión antes de confirmar |
| `src/pages/admin/lotes.astro` | Gestión de lotes |
| `src/pages/admin/sales-map.astro` | Mapa de calor de ventas (React + Leaflet) |
| `src/pages/admin/usuarios.astro` | Gestión de usuarios |

### Frontend — App Operativa (Caficultor/Admin)
> ⚠️ La app operativa **no** vive en `src/pages/app/` (esa carpeta no existe; `/app/*` da 404). Está consolidada bajo `src/pages/admin/` y se sirve en rutas `/admin/*`. La carpeta `apps/mobile/` es un proyecto aparte (app móvil), no rutas del sitio web.

| Archivo | Propósito |
|---|---|
| `src/pages/admin/produccion.astro` | **"Qué sigue"**: bandeja de tareas, ficha del lote y pasos guiados (`src/components/workflow/`). Entrada principal de la operación |
| `src/pages/admin/ingreso.astro` | **App de ingreso (PWA)** para dar de alta cafés y accesorios desde foto, PDF, texto o a mano (`src/components/ingreso/`), y facturas de proveedor (`Factura.jsx`). El producto queda oculto hasta ponerle la foto en `/admin/productos` |
| `src/pages/admin/registrar.astro` | **App de registro (PWA)** para el celular: una pregunta por pantalla para inventario inicial, llegada de cosecha y pendientes (`src/components/registro/`). Inventario inicial en `POST /api/coffee/opening-stock` |
| `server/services/workflowService.js` | Deriva tareas y la historia de cada lote (solo lectura). Textos en `packages/shared/src/workflow.ts` |
| `src/pages/admin/harvest.astro` | Registro de cosechas (historial por etapa) |
| `src/pages/admin/inventory-storage.astro` | Almacenamiento de inventario verde |
| `src/pages/admin/send-roasting.astro` | Enviar a tostión |
| `src/pages/admin/roast-retrieval.astro` | Recibir café tostado |
| `src/pages/admin/roasted-storage.astro` | Almacén de café tostado |
| `src/pages/admin/packaging.astro` | Empaquetado |
| `src/pages/admin/etiquetas.astro` | Generación de etiquetas |
| `src/pages/admin/finanzas.astro` | Dashboard financiero (estructura base) |
| `src/pages/admin/costos.astro` | Costeo por lote: desglose por etapa, costo unitario y margen |
| `src/pages/admin/ventas.astro` | Dashboard de ventas: KPIs, timeline SVG, top productos/ciudades, tabla paginada |
| `src/pages/admin/auditoria.astro` | Logs de auditoría |
| `src/pages/admin/estadisticas.astro` | Estadísticas |

### Componentes
| Archivo | Tipo | Propósito |
|---|---|---|
| `src/components/Head.astro` | Astro | `<head>` reutilizable con SEO meta |
| `src/components/Header.astro` | Astro | Navegación principal, buscador, carrito, granos animados e indicador deslizante con la página actual (`aria-current`). Compacto/oculto al hacer scroll lo maneja `layout.js` |
| `src/components/Footer.astro` | Astro | Footer oscuro con newsletter, columnas (acordeón en móvil) y medios de pago. Lógica en `public/assets/js/footer.js` |
| `src/components/Icon.astro` | Astro | Set de íconos SVG de trazo. Único medio para íconos (sin emojis en el sitio) |
| `src/components/home/*` | Astro | Secciones de la portada ES/EN |
| `src/components/shop/*` | Astro | Secciones compartidas (`DarkHero`, `FeatureGrid`, `NumberedList`, `ChipRow`, `CtaBand`, `PostCard`) y piezas centrales (`BrewGuide`, `SupplyLine`, `RefFlow`, `ProductStack`, `GiftBox`, `DeliveryBags`) |
| `src/components/ProductCard.astro` | Astro | Card de producto para grid de tienda |
| `src/components/Stars.astro` | Astro | Calificación con estrellas fraccionarias + conteo de reseñas |
| `src/components/SearchResults.astro` | Astro | Cuerpo de `/buscar` y `/en/search`, con sus estados vacíos |
| `src/components/SalesHeatmap.jsx` | React | Mapa de calor Leaflet + heatmap plugin |
| `src/components/SalesTable.jsx` | React | Tabla de ventas ordenable |
| `src/components/RoastForm.jsx` | React | Formulario de tostión |

### Layouts
| Archivo | Propósito |
|---|---|
| `src/layouts/Layout.astro` | Público: barra de anuncio + Header + Footer + cart.js + auth-refresh.js + layout.js. `<html lang={lang}>` |
| `src/layouts/AdminLayout.astro` | Admin: auth check, redirect no-admins, noindex |
| `src/layouts/AppLayout.astro` | App: auth para admin/caficultor, timeout 10s, noindex |
| `src/layouts/MobileLayout.astro` | Mobile: layout específico para app operativa mobile |

### Datos Estáticos
| Archivo | Propósito |
|---|---|
| `src/data/products.ts` | 5 productos (3 cafés, 2 accesorios). FUENTE ÚNICA de productos front (migrar a BD) |
| `src/lib/products.ts` | Helpers **puros** de presentación de producto (rating, notas, gramaje, stock). Se importa desde el navegador: sin acceso a BD |
| `src/lib/products.server.ts` | Acceso a datos de producto: `searchProducts()` y `reviewAggregateSql` |
| `src/lib/flags.ts` | Interruptores `SHOW_CUPPING` y `SHOW_TRACEABILITY` (ambos en `false`) |
| `src/lib/brew.ts`, `src/lib/gifts.ts` | Lógica pura con tests: cifras de recetas de las guías y contenido de los kits de regalo |

### Scripts del Cliente (Vanilla JS)
| Archivo | Propósito |
|---|---|
| `public/assets/js/cart.js` | `window.Cart` — localStorage cart API (37 líneas) |
| `public/assets/js/auth-refresh.js` | Auto-refresh de JWT cada 12 min |
| `public/assets/js/admin.js` | Legacy admin panel (localStorage CRUD) |
| `public/assets/js/trazabilidad.js` | Scanner QR + lookup de lotes (ruta apagada por `SHOW_TRACEABILITY`) |
| `public/assets/js/confirmacion.js` | Confirmación de pago: consulta cada 3 s hasta 1 min y vacía el carrito solo si el pedido queda pagado |
| `public/assets/js/layout.js` | Header inteligente (barra de anuncio que se va con el scroll, `nav-compact`, `nav-hidden`), cierre de la barra, localización de enlaces `/en` |
| `public/assets/js/footer.js` | Newsletter del footer (estados por `data-state`, textos ES/EN) y acordeones móviles |
| `src/scripts/shop/*.ts` | Motion de páginas de compra: `sections.ts` para las secciones compartidas y una pieza por página |
| `src/scripts/prefetch.ts` | Precarga de la página siguiente (hover, foco o toque) que se entrega al ClientRouter; reemplaza al prefetch de Astro (`prefetch: false`). Reglas en AGENTS.md 3.21 |

---

## Reglas Específicas para Claude

### Al recibir una tarea:

1. **Lee `AGENTS.md` primero** — contiene todas las convenciones de código, SEO, seguridad, mobile-first.
2. **Verifica el archivo antes de editarlo** — el proyecto tiene archivos legacy y archivos Astro nuevos. No editar archivos legacy sin confirmar que son activos.
3. **Mantén paridad** entre `server/index.js` y `api/index.js` — si agregas un router al standalone, agrégalo también al serverless.
4. **Nunca uses `require()`** — el proyecto es ESM (`"type": "module"`).
5. **Base de datos es Turso/libSQL** — usa `?` para parámetros posicionales (NO `$1, $2`). Fechas: `datetime('now')` no `NOW()`. Sin type casts `::text`. `BOOLEAN` se almacena como 0/1 en SQLite.
6. **Formato de respuesta API** estandarizado: `{ success: true/false, data/error, ... }`.
7. **Al crear páginas**: usa `Layout.astro` o `AdminLayout.astro` según contexto. Incluye `<Head>` con SEO.
8. **CSS**: solo variables CSS. Breakpoints mobile-first estándar (480, 768, 1024, 1400).
9. **Al terminar**: actualiza `CHANGELOG.md` y `AGENTS.md` si aplica.

### Patrones de código aprobados:

```javascript
// Ruta Express con validación, auth y error handling
import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import { query } from '../db.js';
import { authenticateToken, requireRole } from './auth.js';
import { logAudit } from '../services/audit.js';

export const exampleRouter = Router();

exampleRouter.post('/',
  authenticateToken,
  requireRole('admin'),
  [
    body('name').trim().notEmpty().withMessage('Nombre requerido'),
    body('price').isInt({ min: 1 }).withMessage('Precio debe ser positivo'),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ success: false, errors: errors.array() });
    }

    try {
      const { name, price } = req.body;
      const result = await query(
        'INSERT INTO products (name, price) VALUES (?, ?) RETURNING id',
        [name, price]
      );

      await logAudit(req.user.id, 'create', 'product', result.rows[0].id, { name, price });

      res.status(201).json({ success: true, data: result.rows[0] });
    } catch (err) {
      console.error('[POST /api/example] Error:', err);
      res.status(500).json({ success: false, error: 'Error interno del servidor' });
    }
  }
);
```

### Cosas que NO debes hacer:

- ❌ Crear archivos `.md` de documentación de cambios (excepto actualizar `CHANGELOG.md` y `AGENTS.md`)
- ❌ Usar `require()` o `module.exports`
- ❌ Interpolar variables en queries SQL
- ❌ Almacenar tokens en localStorage
- ❌ Usar colores hex hardcodeados en CSS
- ❌ Crear breakpoints no estándar
- ❌ Olvidar SEO meta tags en páginas públicas
- ❌ Crear páginas sin responsive design
- ❌ Ignorar la paridad `server/index.js` ↔ `api/index.js`
- ❌ Usar voseo argentino ni regionalismos ajenos al español colombiano (probá, tomá, querés, tenés, dale, che, etc.)

### Idioma de la UI — Español Colombia (es-CO)

Todo texto en español que aparezca en la interfaz (etiquetas, errores, placeholders, mensajes vacíos, botones, toasts) **debe estar en español formal colombiano**:

- Tratamiento con **"usted"** en flujos transaccionales y mensajes del sistema.
- Tratamiento con **"tú"** solo en copy de marketing donde el tono así lo requiera.
- **Nunca voseo**: ❌ "Probá", "Ingresá", "Hacé clic" → ✅ "Intente", "Ingrese", "Haga clic".
- Consultar la tabla de ejemplos en `AGENTS.md` sección 8 (Español Colombia).

---

## Variables de Entorno Requeridas

```bash
# Base de datos Turso/libSQL
TURSO_DATABASE_URL=libsql://tu-db.turso.io
TURSO_AUTH_TOKEN=tu_token_de_turso

# Auth
JWT_SECRET=<min 32 chars>
JWT_REFRESH_SECRET=<min 32 chars>

# Email (Resend)
RESEND_API_KEY=re_xxxx
RESEND_FROM_EMAIL=noreply@dobleyo.cafe

# Site
SITE_BASE_URL=https://dobleyo.cafe
NODE_ENV=production
PORT=4000

# Admin setup
ADMIN_EMAIL=admin@dobleyo.cafe
ADMIN_PASSWORD=<secure password>
SETUP_SECRET_KEY=<random string>

# MercadoLibre
ML_ACCESS_TOKEN=APP_USR-xxxx
ML_SELLER_ID=123456

# Pagos: pasarela activa (epayco | wompi) y sus llaves
PAYMENT_PROVIDER=epayco
EPAYCO_PUBLIC_KEY=xxxx
EPAYCO_PRIVATE_KEY=xxxx
EPAYCO_CUSTOMER_ID=xxxx
EPAYCO_P_KEY=xxxx
EPAYCO_TEST=false
WOMPI_PUBLIC_KEY=pub_xxxx
WOMPI_PRIVATE_KEY=prv_xxxx
WOMPI_EVENTS_SECRET=events_xxxx
MERCADOPAGO_ACCESS_TOKEN=APP_USR-xxxx
MERCADOPAGO_PUBLIC_KEY=APP_USR-xxxx
```

---

## Modelo de Datos — Tablas Principales

> Schema completo en `db/schema.sql` (1082 líneas). Aquí las tablas más referenciadas:

### Core
- `users` — Todos los roles (admin, client, provider, caficultor)
- `products` — Productos con categoría, origen, proceso, tueste, precio
- `lots` — Lotes de café con trazabilidad completa
- `orders` — (POR CREAR en Fase 4) Pedidos del e-commerce
- `order_items` — (POR CREAR) Ítems de cada pedido

### Producción / Trazabilidad
- `coffee_harvests` — Cosechas en finca (migración)
- `green_coffee_inventory` — Inventario de café verde
- `roast_batches` — Lotes de tostión con datos de curva
- `production_orders` — Órdenes de manufactura
- `production_quality_checks` — Cupping SCA scores
- `generated_labels` — Etiquetas con QR y metadata

### Finanzas
- `accounting_accounts` — Plan de cuentas (doble partida)
- `accounting_entries` + `accounting_entry_lines` — Asientos contables
- `sales_invoices` + `purchase_invoices` — Facturación
- `payments` + `payment_allocations` — Pagos multi-factura
- `expenses` — Gastos con aprobación
- `budgets` + `budget_lines` — Presupuestos

### Ventas Externas
- `sales_tracking` — Datos de MercadoLibre con geocoordenadas

### Fincas (POR CREAR en Fase 7)
- `farms` — Fincas con datos geográficos, galería, caficultor

---

## Orden de Ejecución de Fases

```
Fase 0  →  Fase 1  →  Fase 2  →  Fase 3  →  Fase 4  →  Fase 5
(docs)    (estab.)   (mobile)   (legal)    (pagos)   (trazab.)

→  Fase 6  →  Fase 7  →  Fase 8  →  Fase 9   →  Fase 10  →  Fase 11  →  Fase 12
  (finanz.)  (fincas)   (heatmap)  (i18n/USA)   (admin)     (SEO/sec)   (CI/CD)
```

Cada fase termina con documentación en `AGENTS.md` y `CHANGELOG.md`.
