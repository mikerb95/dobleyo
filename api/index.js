import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import { logger, httpLoggerOptions } from '../server/logger.js';
import { stockRouter } from '../server/routes/stock.js';
import { authRouter } from '../server/routes/auth.js';
import { setupRouter } from '../server/routes/setup.js';
import { lotsRouter } from '../server/routes/lots.js';
import { mercadolibreRouter } from '../server/routes/mercadolibre.js';
import { coffeeRouter } from '../server/routes/coffee.js';
import { inventoryRouter } from '../server/routes/inventory.js';
import { storageRouter } from '../server/routes/storage.js';
import { usersRouter } from '../server/routes/users.js';
import { labelsRouter } from '../server/routes/labels.js';
import { devtoolsRouter } from '../server/routes/devtools.js';
import { caficultorRouter } from '../server/routes/caficultor.js';
import { emailRouter } from '../server/routes/emails.js';
import { contactRouter } from '../server/routes/contact.js';
import { productionRouter } from '../server/routes/production.js';
import { ordersRouter } from '../server/routes/orders.js';
import { shippingRouter } from '../server/routes/shipping.js';
import { trackingRouter } from '../server/routes/tracking.js';
import { subscriptionsRouter } from '../server/routes/subscriptions.js';
import { traceabilityRouter } from '../server/routes/traceability.js';
import { financeRouter } from '../server/routes/finance.js';
import { costsRouter } from '../server/routes/costs.js';
import { farmsRouter } from '../server/routes/farms.js';
import { heatmapRouter } from '../server/routes/heatmap.js';
import { productsRouter } from '../server/routes/products.js';
import { blogRouter } from '../server/routes/blog.js';
import auditRouter from '../server/routes/audit.js';
import { systemRouter } from '../server/routes/system.js';
import { couponsRouter } from '../server/routes/coupons.js';
import { externalSalesRouter } from '../server/routes/external-sales.js';
import { crmRouter } from '../server/routes/crm.js';
import { dashboardRouter } from '../server/routes/dashboard.js';
import { notificationsRouter } from '../server/routes/notifications.js';
import { forecastRouter } from '../server/routes/forecast.js';
import { accountRouter } from '../server/routes/account.js';
import { asistenteRouter } from '../server/routes/asistente.js';
import { ingresoRouter } from '../server/routes/ingreso.js';
import { materialsRouter } from '../server/routes/materials.js';
import { fncRouter } from '../server/routes/fnc.js';
import { globalLimiter } from '../server/middleware/rateLimit.js';
import { healthCheck } from '../server/db.js';
import { medidorDesdeEnv } from '../server/medidor.mjs';

const app = express();

// Detrás del proxy de Vercel: confiar en el primer hop para que req.ip refleje
// la IP real del cliente (X-Forwarded-For). Sin esto, el rate limiting agrupa a
// todos los usuarios bajo la IP del proxy y se vuelve inútil o bloquea a todos.
app.set('trust proxy', 1);

// Medidor de cómputo (server/medidor.mjs, generado en el portafolio de
// codebymike): mide lo que la API gasta de la cuota de Vercel y lo reporta al
// panel. Primero de todos para medir la petición entera. Sin COMPUTO_PROYECTO
// y COMPUTO_SECRETO no hace nada.
app.use(medidorDesdeEnv().express());

app.use(pinoHttp(httpLoggerOptions));

// Seguridad: Headers HTTP seguros con CSP habilitado (BUG-011 resuelto Fase 11)
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      frameAncestors: ["'self'"], // anti-clickjacking
      formAction: ["'self'", "https://checkout.wompi.co", "https://*.epayco.co", "https://www.mercadopago.com"],
      scriptSrc: ["'self'", "https://checkout.wompi.co", "https://checkout.epayco.co", "https://www.mercadopago.com", "https://sdk.mercadopago.com", "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/", "https://accounts.google.com", "https://www.gstatic.com"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com", "https://unpkg.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:", "blob:"],
      connectSrc: ["'self'", "https://checkout.wompi.co", "https://*.epayco.co", "https://api.secure.payco.co", "https://nominatim.openstreetmap.org", "https://api.mercadopago.com", "https://accounts.google.com", "https://www.gstatic.com"],
      frameSrc: ["'self'", "https://checkout.wompi.co", "https://*.epayco.co", "https://www.mercadopago.com", "https://accounts.google.com"],
      mediaSrc: ["'self'", "https:", "blob:"],
      workerSrc: ["'self'", "blob:"],
    },
  },
  crossOriginEmbedderPolicy: false, // Requerido para Leaflet y tiles de mapa externos
}));

// Basic Middleware
app.use(cookieParser());
// rawBody: el webhook de Resend firma los bytes exactos del cuerpo (ver routes/emails.js).
app.use(express.json({
  verify: (req, _res, buf) => {
    if (req.originalUrl?.startsWith('/api/emails/webhook')) req.rawBody = buf;
  },
}));

// CORS - permitir múltiples orígenes
const allowedOrigins = [
  'https://dobleyo.cafe',
  'https://www.dobleyo.cafe',
  'https://dobleyo.vercel.app',
];
// Los orígenes locales solo fuera de producción: con credentials: true, cualquier
// servidor que corra en localhost en el equipo de un admin podría llamar la API
// con su sesión.
if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.push('http://localhost:4321', 'http://localhost:3000');
}
if (process.env.SITE_BASE_URL && !allowedOrigins.includes(process.env.SITE_BASE_URL)) {
  allowedOrigins.push(process.env.SITE_BASE_URL);
}

app.use(cors({
  origin: function (origin, callback) {
    // Sin 'origin' = petición no-navegador (SSR, webhooks Wompi/ML, health, curl).
    // CORS solo aplica al navegador; su control real aquí es el JWT / la firma del
    // webhook, no la cabecera Origin. Por eso se permiten.
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    // Origen de navegador no permitido: respondemos SIN cabeceras CORS (el navegador
    // bloquea la lectura) en lugar de lanzar un Error, que produciría un 500 con traza.
    logger.warn({ origin }, '[CORS] Origen bloqueado');
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Set-Cookie']
}));

// Red de seguridad global contra abuso (excluye webhooks y health, ver rateLimit.js)
app.use('/api', globalLimiter);

// Routes
app.use('/api/auth', authRouter);
app.use('/api/account', accountRouter);
app.use('/api/asistente', asistenteRouter);
app.use('/api/ingreso', ingresoRouter);
app.use('/api/fnc', fncRouter);
app.use('/api/stock', stockRouter);
app.use('/api/lots', lotsRouter);
app.use('/api/setup', setupRouter);
app.use('/api/labels', labelsRouter);
app.use('/api/mercadolibre', mercadolibreRouter);
app.use('/api/coffee', coffeeRouter);
app.use('/api/inventory', inventoryRouter);
app.use('/api/storage', storageRouter);
app.use('/api/materials', materialsRouter);
app.use('/api/users', usersRouter);
app.use('/api/devtools', devtoolsRouter);
app.use('/api/caficultor', caficultorRouter);
app.use('/api/emails', emailRouter);
app.use('/api/contact', contactRouter);
app.use('/api/production', productionRouter);
app.use('/api/orders', ordersRouter);
app.use('/api/shipping', shippingRouter);
app.use('/api/tracking', trackingRouter);
app.use('/api/subscriptions', subscriptionsRouter);
app.use('/api/traceability', traceabilityRouter);
app.use('/api/finance', financeRouter);
app.use('/api/costs', costsRouter);
app.use('/api/farms', farmsRouter);
app.use('/api/heatmap', heatmapRouter);
app.use('/api/blog', blogRouter);
app.use('/api/products', productsRouter);
// Webhook Wompi delegado al router de órdenes
app.post('/api/wompi/webhook', (req, res, next) => { req.url = '/wompi/webhook'; ordersRouter(req, res, next); });
// Confirmación de ePayco, misma delegación (ePayco la llama por POST o GET)
app.all('/api/epayco/confirmation', (req, res, next) => { req.url = '/epayco/confirmation' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''); ordersRouter(req, res, next); });
app.use('/api/audit', auditRouter);
app.use('/api/coupons', couponsRouter);
app.use('/api/external-sales', externalSalesRouter);
app.use('/api/system', systemRouter);
app.use('/api/crm', crmRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/notifications', notificationsRouter);
app.use('/api/ml', forecastRouter);

// Health Check — ping real a Turso/libSQL
app.get('/api/health', async (req, res) => {
  const db = await healthCheck();
  res.status(db.ok ? 200 : 503).json({
    status: db.ok ? 'ok' : 'degraded',
    time: new Date().toISOString(),
    db: db.ok ? 'connected' : 'error',
  });
  // El detalle (host, credenciales mal puestas) va al log, no a una URL pública.
  if (!db.ok) logger.error({ error: db.error }, '[GET /api/health] Base de datos no disponible');
});

// MercadoPago — stub (Fase 4, pendiente)
app.post('/api/mp/create_preference', async (req, res) => {
  return res.status(501).json({ error: 'MercadoPago pendiente de configuración' });
});

app.post('/api/mp/webhook', express.json(), async (req, res) => {
  res.sendStatus(200);
});

// Export for Vercel serverless
export default app;
