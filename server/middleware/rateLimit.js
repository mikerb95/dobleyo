import rateLimit from 'express-rate-limit';
import jwt from 'jsonwebtoken';

// Ningún limitador lleva keyGenerator propio: el de express-rate-limit ya usa
// ipKeyGenerator(req.ip) (con trust proxy 1, la IP real del cliente). Pasar
// ipKeyGenerator directo como keyGenerator le entrega la petición entera y el
// límite deja de contar (DEBT-028, corregido el 2026-12-22).

/**
 * ¿La petición trae una sesión válida de administrador? El límite global y el
 * apiLimiter son una red contra abuso anónimo: el panel hace muchas llamadas
 * por página y el equipo suele compartir la IP de la oficina, así que con una
 * sesión de admin no cuentan. El token se verifica con la firma: no se puede
 * inventar.
 */
export function isAdminSession(req) {
  const secret = process.env.JWT_SECRET;
  if (!secret) return false;
  let token = req.cookies?.auth_token;
  if (!token) {
    const header = req.headers?.authorization;
    if (header && header.startsWith('Bearer ')) token = header.substring(7);
  }
  if (!token) return false;
  try {
    const session = jwt.verify(token, secret);
    return !session.type && session.role === 'admin';
  } catch {
    return false;
  }
}

/**
 * Rate limiters para endpoints críticos de autenticación
 */

// Limiter para login - más estricto (5 intentos fallidos por 15 minutos). Solo
// cuentan los fallos: un ingreso correcto (o el paso por GitHub/Google) no gasta
// cupo, así que varias personas de una oficina pueden entrar sin bloquearse.
export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 5, // Máximo 5 intentos
  message: {
    error: 'Demasiados intentos de inicio de sesión. Intente de nuevo en 15 minutos.',
    retryAfter: 900 // segundos
  },
  standardHeaders: true, // Enviar info en headers RateLimit-*
  legacyHeaders: false, // Deshabilitar headers X-RateLimit-*
  skipSuccessfulRequests: true, // Solo cuentan los intentos fallidos
});

// Limiter para registro: 10 intentos fallidos por hora (correo ya registrado,
// datos inválidos). Con 3 una persona que se equivoca varias veces quedaba
// bloqueada una hora.
export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  max: 10, // Máximo 10 intentos fallidos
  message: {
    error: 'Demasiados intentos de registro. Intente de nuevo más tarde.',
    retryAfter: 3600
  },
  standardHeaders: true,
  legacyHeaders: false,
  skipSuccessfulRequests: true, // Solo contar fallos
});

// Limiter para refresh token - detectar uso abusivo. Solo cuentan los fallos
// (token inválido o vencido): una renovación correcta nunca se bloquea, porque
// un 429 aquí cierra la sesión de quien está trabajando.
export const refreshLimiter = rateLimit({
  windowMs: 5 * 60 * 1000, // 5 minutos
  max: 10, // Máximo 10 renovaciones fallidas
  skipSuccessfulRequests: true,
  message: {
    error: 'Demasiadas solicitudes para renovar la sesión. Espere unos minutos.',
    retryAfter: 300
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Limiter general para API - prevenir abuso general. Es una sola instancia
// compartida por varios routers del panel (inventario, café, etiquetas, bodega,
// costos, ventas externas, correos, contacto): con sesión de admin no cuenta.
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100, // Máximo 100 requests
  skip: isAdminSession,
  message: {
    error: 'Demasiadas solicitudes desde esta conexión. Intente de nuevo más tarde.',
    retryAfter: 900
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Limiter para correos de cuenta (olvido de contraseña, reenvío de verificación):
// cada solicitud dispara un correo, así que se limita fuerte para que nadie use el
// endpoint para inundar el buzón de un tercero ni quemar la cuota de Resend.
export const accountEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hora
  max: 5,
  message: {
    error: 'Demasiadas solicitudes. Por favor, intente de nuevo en una hora.',
    retryAfter: 3600
  },
  standardHeaders: true,
  legacyHeaders: false
});

// Limiter para el flujo de compra: creación de órdenes y validación de cupones.
// Evita la creación masiva de órdenes 'pending' —bloat de BD, quema de cupones y
// disparo de geocoding externo (Nominatim)— sin estorbar un checkout normal, que
// hace pocas peticiones. Más estricto que el globalLimiter (red amplia).
export const checkoutLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 20, // Máximo 20 órdenes/validaciones por IP
  message: {
    error: 'Demasiados intentos de compra. Por favor, espere unos minutos e intente de nuevo.',
    retryAfter: 900
  },
  standardHeaders: true,
  legacyHeaders: false,
  // En tests el router se monta aislado; el contador en memoria persistiría entre
  // casos y los volvería no deterministas. En producción/dev sí aplica.
  skip: () => process.env.NODE_ENV === 'test',
});

// Limiter global montado en todo /api — red de seguridad contra abuso/scraping.
// Holgado para no romper navegación normal de la SPA (muchos GET por sesión).
// Excluye webhooks server-to-server (pagos, transportadoras, MercadoLibre, Resend),
// health checks y sesiones de admin: perder una confirmación de pago o un aviso
// de entrega es peor que dejar pasar ese tráfico.
export const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 600, // Máximo 600 requests por IP
  message: {
    error: 'Demasiadas solicitudes desde esta conexión. Intente de nuevo más tarde.',
    retryAfter: 900
  },
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => {
    const url = (req.originalUrl || req.url || '').split('?')[0];
    // Webhooks de pagos, transportadoras, MercadoLibre y Resend: cada uno valida
    // su firma o token y los de transportadoras y ML tienen su propio límite.
    return url.includes('/webhook') ||
           url.includes('/epayco/confirmation') ||
           url.endsWith('/health') ||
           isAdminSession(req);
  }
});
