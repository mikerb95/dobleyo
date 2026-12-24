import { Resend } from 'resend';
import { logger } from '../logger.js';
import { query } from '../db.js';
import { trackingPageUrl } from '../utils/trackingLink.js';

// Servicio central de correo (Resend).
//
// Todas las funciones devuelven { success, id?, mock?, skipped?, error? } y nunca
// lanzan: el SDK de Resend tampoco lanza ante un rechazo (responde { data, error }),
// así que quien necesite saber si el correo salió debe revisar `success`.
//
// Sin RESEND_API_KEY el servicio funciona en modo simulado: registra el envío en el
// log y responde success con mock: true (útil en desarrollo y en tests).

const resend = process.env.RESEND_API_KEY ? new Resend(process.env.RESEND_API_KEY) : null;
const FROM_EMAIL = process.env.RESEND_FROM_EMAIL || 'noreply@dobleyo.cafe';
const FROM_NAME = process.env.RESEND_FROM_NAME || 'DobleYo Café';
const REPLY_TO = process.env.RESEND_REPLY_TO || process.env.ADMIN_EMAIL || undefined;
const SITE_URL = (process.env.SITE_BASE_URL || 'https://dobleyo.cafe').replace(/\/$/, '');
// Sitio en inglés (mismo dominio que usan la redirección del pago y el seguimiento).
const EN_SITE_URL = 'https://en.dobleyo.cafe';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || 'admin@dobleyo.cafe';

// Resend admite hasta 100 correos por llamada de batch.
const BATCH_SIZE = 100;

// Paleta de marca. Los clientes de correo no soportan variables CSS, por eso los
// colores viven aquí (mismos valores que :root en public/assets/css/styles.css).
const C = {
  espresso: '#2b1d15',
  cream: '#f6f1ea',
  caramel: '#b4642f',
  caramelTint: '#f7ece3',
  leaf: '#3e5d3a',
  leafBg: '#eaf0e6',
  danger: '#a33d2a',
  dangerBg: '#fbeae5',
  muted: '#6f6259',
  line: '#e8e0d6',
  white: '#ffffff',
};

const FONT_BODY = "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const FONT_DISPLAY = "Georgia, 'Times New Roman', serif";

// ─── Utilidades ──────────────────────────────────────────────────────────────

/** Escapa texto para insertarlo en HTML. Todo dato que venga de un usuario pasa por aquí. */
export function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Texto multilínea → HTML con saltos de línea, escapado. */
const escMultiline = (value) => esc(value).replace(/\r?\n/g, '<br>');

const cop = (v) => `$${Number(v ?? 0).toLocaleString('es-CO', { maximumFractionDigits: 0 })}`;

// Idioma de un correo de pedido: el que guardó el pedido al comprarse
// (customer_orders.lang). Cualquier otro valor, o ninguno, es español.
const isEn = (lang) => lang === 'en';

/** Pesos en el idioma del correo. En inglés lleva "COP", como el sitio (src/lib/money.ts). */
const money = (v, lang) => (isEn(lang)
  ? `$${Number(v ?? 0).toLocaleString('en-US', { maximumFractionDigits: 0 })} COP`
  : cop(v));

const firstNameOf = (name) => String(name || '').trim().split(/\s+/)[0] || '';

const greeting = (name, lang = 'es') => {
  const first = firstNameOf(name);
  if (isEn(lang)) return first ? `Hi ${esc(first)},` : 'Hi,';
  return first ? `Hola ${esc(first)},` : 'Hola,';
};

/** Versión de texto plano a partir del HTML (la parte text/plain del correo). */
function htmlToText(html) {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<div data-preheader[\s\S]*?<\/div>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    // Cada fila de tabla en una sola línea ("Pedido  DY-123").
    .replace(/<tr[\s\S]*?<\/tr>/gi, (row) => row.replace(/\s*\n\s*/g, ' '))
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => {
      const text = label.replace(/<[^>]+>/g, '').trim();
      return text && text !== href ? `${text} (${href})` : href;
    })
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|tr|div|table)>/gi, '\n\n')
    .replace(/<\/td>/gi, '  ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_m, code) => String.fromCharCode(Number(code)))
    .replace(/[\u034f\u00a0]/g, ' ')
    .replace(/^[ \t]+|[ \t]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// ─── Bloques de la plantilla ─────────────────────────────────────────────────

function button(url, label) {
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:28px 0;">
      <tr><td style="border-radius:8px;background:${C.espresso};">
        <a href="${esc(url)}" style="display:inline-block;padding:14px 32px;font-family:${FONT_BODY};font-size:15px;font-weight:600;color:${C.white};text-decoration:none;border-radius:8px;">${esc(label)}</a>
      </td></tr>
    </table>`;
}

/** Caja de datos clave/valor con fondo tintado. `rows`: [[etiqueta, valorHTML], ...] */
function infoBox(rows, tone = 'neutral') {
  const bg = tone === 'danger' ? C.dangerBg : tone === 'success' ? C.leafBg : C.caramelTint;
  const body = rows
    .map(([label, value]) => `
      <tr>
        <td style="padding:4px 0;font-size:14px;color:${C.muted};white-space:nowrap;vertical-align:top;">${esc(label)}</td>
        <td style="padding:4px 0 4px 16px;font-size:14px;color:${C.espresso};font-weight:600;">${value}</td>
      </tr>`)
    .join('');
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${bg};border-radius:10px;margin:20px 0;">
      <tr><td style="padding:16px 20px;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0">${body}</table>
      </td></tr>
    </table>`;
}

function note(html, tone = 'neutral') {
  const bg = tone === 'danger' ? C.dangerBg : tone === 'success' ? C.leafBg : C.caramelTint;
  return `<p style="margin:20px 0;padding:14px 18px;background:${bg};border-radius:10px;font-size:14px;color:${C.espresso};">${html}</p>`;
}

const p = (html) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.65;color:${C.espresso};">${html}</p>`;
const small = (html) => `<p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:${C.muted};">${html}</p>`;

/** Enlace en crudo debajo de un botón, para clientes que bloquean botones. */
const fallbackLink = (url, lang = 'es') =>
  small(`${isEn(lang) ? "If the button doesn't work, copy and paste this link into your browser:" : 'Si el botón no funciona, copie y pegue este enlace en su navegador:'}<br><a href="${esc(url)}" style="color:${C.caramel};word-break:break-all;">${esc(url)}</a>`);

/**
 * Plantilla base de todos los correos.
 * @param {object} o
 * @param {string} o.preheader   Texto de vista previa en la bandeja (no se ve en el cuerpo).
 * @param {string} o.heading     Título principal (ya escapado si trae datos de usuario).
 * @param {string} o.body        HTML del cuerpo.
 * @param {string} [o.footer]    HTML extra del pie (p. ej. enlace para darse de baja).
 * @param {string} [o.lang]      'en' para los correos de pedidos hechos en el sitio en inglés.
 */
function layout({ preheader = '', heading, body, footer = '', lang = 'es' }) {
  const year = new Date().getFullYear();
  const en = isEn(lang);
  const home = en ? EN_SITE_URL : SITE_URL;
  return `<!DOCTYPE html>
<html lang="${en ? 'en' : 'es'}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>${esc(heading.replace(/<[^>]+>/g, ''))}</title>
</head>
<body style="margin:0;padding:0;background:${C.cream};">
  <div data-preheader style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${esc(preheader)}&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;&nbsp;&#847;</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.cream};">
    <tr><td align="center" style="padding:32px 16px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;">
        <tr><td align="center" style="padding:0 0 24px;">
          <a href="${home}" style="font-family:${FONT_DISPLAY};font-size:26px;font-weight:700;color:${C.espresso};text-decoration:none;">DobleYo <span style="color:${C.caramel};">Café</span></a>
        </td></tr>
        <tr><td style="background:${C.white};border-radius:16px;padding:36px 32px;font-family:${FONT_BODY};">
          <h1 style="margin:0 0 20px;font-family:${FONT_DISPLAY};font-size:24px;line-height:1.3;color:${C.espresso};">${heading}</h1>
          ${body}
        </td></tr>
        <tr><td align="center" style="padding:24px 8px 0;font-family:${FONT_BODY};font-size:12px;line-height:1.6;color:${C.muted};">
          ${footer ? `${footer}<br><br>` : ''}
          ${en ? 'DobleYo Café · Specialty coffee from Colombia' : 'DobleYo Café · Café de especialidad colombiano'}<br>
          <a href="${home}" style="color:${C.muted};">${en ? 'en.dobleyo.cafe' : 'dobleyo.cafe'}</a> · © ${year}
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Lista de supresión ──────────────────────────────────────────────────────

/**
 * Correos que rebotaron de forma permanente o marcaron spam (los registra el
 * webhook de Resend). Enviarles de nuevo daña la reputación del dominio.
 */
async function isSuppressed(email) {
  try {
    const r = await query('SELECT 1 FROM email_suppressions WHERE email = ? LIMIT 1', [String(email).toLowerCase()]);
    return r.rows.length > 0;
  } catch (err) {
    // Tabla aún no migrada: no bloquear el envío.
    logger.warn({ err: err.message }, '[email] No se pudo consultar email_suppressions');
    return false;
  }
}

export async function suppressEmail(email, reason, detail = null) {
  await query(
    `INSERT INTO email_suppressions (email, reason, detail) VALUES (?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET reason = excluded.reason, detail = excluded.detail, updated_at = datetime('now')`,
    [String(email).toLowerCase(), reason, detail]
  );
}

// ─── Envío ───────────────────────────────────────────────────────────────────

/**
 * Envía un correo. Punto único de salida hacia Resend.
 * @param {object} o
 * @param {string|string[]} o.to
 * @param {string} o.subject
 * @param {string} o.html
 * @param {string} [o.text]            Por defecto se deriva del HTML.
 * @param {string} o.category          Etiqueta para filtrar en el panel de Resend (p. ej. 'password_reset').
 * @param {string} [o.idempotencyKey]  Resend descarta duplicados con la misma clave durante 24 h.
 * @param {string|string[]} [o.replyTo]
 * @param {Record<string,string>} [o.headers]
 * @param {boolean} [o.ignoreSuppression]  Solo para correos internos al equipo.
 */
export async function sendEmail({ to, subject, html, text, category, idempotencyKey, replyTo, headers, ignoreSuppression = false }) {
  const recipients = Array.isArray(to) ? to : [to];
  if (!recipients.length || recipients.some((r) => !r)) {
    return { success: false, error: 'Destinatario vacío' };
  }

  if (!ignoreSuppression) {
    for (const r of recipients) {
      if (await isSuppressed(r)) {
        logger.warn({ to: r, category }, '[email] Destinatario en lista de supresión; no se envía');
        return { success: false, skipped: true, error: 'Destinatario suprimido (rebote o queja previa)' };
      }
    }
  }

  if (!resend) {
    logger.info({ to: recipients, subject, category }, '[email:mock] Correo simulado (sin RESEND_API_KEY)');
    return { success: true, mock: true };
  }

  try {
    const { data, error } = await resend.emails.send(
      {
        from: `${FROM_NAME} <${FROM_EMAIL}>`,
        to: recipients,
        subject,
        html,
        text: text ?? htmlToText(html),
        replyTo: replyTo ?? REPLY_TO,
        headers,
        tags: category ? [{ name: 'category', value: category }] : undefined,
      },
      idempotencyKey ? { idempotencyKey } : undefined
    );
    if (error) {
      logger.error({ error, to: recipients, category }, '[email] Resend rechazó el envío');
      return { success: false, error };
    }
    return { success: true, id: data?.id };
  } catch (error) {
    logger.error({ err: error, to: recipients, category }, '[email] Error de red enviando a Resend');
    return { success: false, error };
  }
}

// ─── Cuenta ──────────────────────────────────────────────────────────────────

// Los correos de cuenta salen en el idioma de la cuenta (user_preferences.language)
// o en el de la página desde la que se pidieron; los enlaces van al sitio de ese idioma.
export const sendVerificationEmail = async (email, token, name = '', lang = 'es') => {
  const en = isEn(lang);
  const url = `${en ? EN_SITE_URL : SITE_URL}/verify-email?token=${encodeURIComponent(token)}`;
  return sendEmail({
    to: email,
    subject: en ? 'Confirm your email for DobleYo Café' : 'Confirme su correo en DobleYo Café',
    category: 'account_verification',
    html: layout({
      lang,
      preheader: en ? 'One click to activate your account.' : 'Un clic para activar su cuenta.',
      heading: en ? 'Confirm your email' : 'Confirme su correo',
      body: en
        ? `
        ${p(greeting(name, lang))}
        ${p('Thanks for creating your DobleYo Café account. To activate it, please confirm that this email address is yours:')}
        ${button(url, 'Confirm my email')}
        ${fallbackLink(url, lang)}
        ${small('The link expires in 24 hours. If you did not create this account, you can ignore this message.')}
      `
        : `
        ${p(greeting(name))}
        ${p('Gracias por crear su cuenta en DobleYo Café. Para activarla, confirme que este correo le pertenece:')}
        ${button(url, 'Confirmar mi correo')}
        ${fallbackLink(url)}
        ${small('El enlace vence en 24 horas. Si usted no creó esta cuenta, puede ignorar este mensaje.')}
      `,
    }),
  });
};

export const sendWelcomeEmail = async (email, name = '', lang = 'es') => {
  const en = isEn(lang);
  return sendEmail({
    to: email,
    subject: en ? 'Welcome to DobleYo Café' : 'Bienvenido a DobleYo Café',
    category: 'welcome',
    idempotencyKey: `welcome/${String(email).toLowerCase()}`,
    html: layout({
      lang,
      preheader: en ? 'Your account is now active.' : 'Su cuenta ya está activa.',
      heading: en ? 'Your account is ready' : 'Su cuenta está lista',
      body: en
        ? `
        ${p(greeting(name, lang))}
        ${p('Your email is confirmed. From your account you can follow your orders, save addresses and favorites, and manage your coffee subscription.')}
        ${button(`${EN_SITE_URL}/shop`, 'Browse our coffees')}
        ${small(`Questions? Reply to this email or write to us from <a href="${EN_SITE_URL}/contact" style="color:${C.caramel};">our contact page</a>.`)}
      `
        : `
        ${p(greeting(name))}
        ${p('Su correo quedó confirmado. Desde su cuenta puede seguir sus pedidos, guardar direcciones y favoritos, y administrar su suscripción de café.')}
        ${button(`${SITE_URL}/tienda`, 'Ver los cafés')}
        ${small(`¿Preguntas? Responda este correo o escríbanos desde <a href="${SITE_URL}/contacto" style="color:${C.caramel};">la página de contacto</a>.`)}
      `,
    }),
  });
};

export const sendPasswordResetEmail = async (email, name, token, lang = 'es') => {
  const en = isEn(lang);
  const url = en
    ? `${EN_SITE_URL}/reset-password?token=${encodeURIComponent(token)}`
    : `${SITE_URL}/restablecer-contrasena?token=${encodeURIComponent(token)}`;
  return sendEmail({
    to: email,
    subject: en ? 'Reset your DobleYo Café password' : 'Restablezca su contraseña de DobleYo Café',
    category: 'password_reset',
    html: layout({
      lang,
      preheader: en ? 'We received a request to change your password.' : 'Recibimos una solicitud para cambiar su contraseña.',
      heading: en ? 'Reset your password' : 'Restablecer contraseña',
      body: en
        ? `
        ${p(greeting(name, lang))}
        ${p('We received a request to reset the password for your account. Click the button to choose a new one:')}
        ${button(url, 'Choose a new password')}
        ${fallbackLink(url, lang)}
        ${note('The link expires in <strong>1 hour</strong> and can only be used once.')}
        ${small('If you did not request this, ignore this email: your current password still works and nobody else can use this link.')}
      `
        : `
        ${p(greeting(name))}
        ${p('Recibimos una solicitud para restablecer la contraseña de su cuenta. Haga clic en el botón para elegir una nueva:')}
        ${button(url, 'Elegir nueva contraseña')}
        ${fallbackLink(url)}
        ${note('El enlace vence en <strong>1 hora</strong> y solo se puede usar una vez.')}
        ${small('Si usted no lo solicitó, ignore este correo: su contraseña actual sigue funcionando y nadie más puede usar este enlace.')}
      `,
    }),
  });
};

export const sendPasswordChangedEmail = async (email, name, { sessionsRevoked = false, lang = 'es' } = {}) => {
  const en = isEn(lang);
  const when = new Date().toLocaleString(en ? 'en-US' : 'es-CO', { timeZone: 'America/Bogota', dateStyle: 'long', timeStyle: 'short' });
  return sendEmail({
    to: email,
    subject: en ? 'Your password was updated' : 'Su contraseña fue actualizada',
    category: 'password_changed',
    html: layout({
      lang,
      preheader: en ? 'Security notice for your account.' : 'Aviso de seguridad de su cuenta.',
      heading: en ? 'Password updated' : 'Contraseña actualizada',
      body: en
        ? `
        ${p(greeting(name, lang))}
        ${p(`The password for your DobleYo Café account was changed on ${esc(when)} (Colombia time).${sessionsRevoked ? ' For your security, we signed you out on all your devices.' : ''}`)}
        ${note(`<strong>Wasn't you?</strong> Reset your password right away from <a href="${EN_SITE_URL}/forgot-password" style="color:${C.danger};">this link</a> and let us know by replying to this email.`, 'danger')}
      `
        : `
        ${p(greeting(name))}
        ${p(`La contraseña de su cuenta en DobleYo Café se cambió el ${esc(when)} (hora de Colombia).${sessionsRevoked ? ' Por seguridad, cerramos las sesiones abiertas en todos sus dispositivos.' : ''}`)}
        ${note(`<strong>¿No fue usted?</strong> Restablezca la contraseña de inmediato desde <a href="${SITE_URL}/recuperar-contrasena" style="color:${C.danger};">este enlace</a> y avísenos respondiendo este correo.`, 'danger')}
      `,
    }),
  });
};

export const sendCaficultorDecisionEmail = async (email, name, { approved, reason }) =>
  sendEmail({
    to: email,
    subject: approved ? 'Su solicitud de caficultor fue aprobada' : 'Respuesta a su solicitud de caficultor',
    category: approved ? 'caficultor_approved' : 'caficultor_rejected',
    html: layout({
      preheader: approved ? 'Ya puede registrar sus cosechas.' : 'Revisamos su solicitud.',
      heading: approved ? 'Bienvenido como caficultor' : 'Revisamos su solicitud',
      body: approved
        ? `
          ${p(greeting(name))}
          ${p('Aprobamos su solicitud. Su cuenta ya tiene acceso al panel de caficultor, donde puede registrar cosechas y seguir el recorrido de su café hasta la venta.')}
          ${button(`${SITE_URL}/admin/produccion`, 'Ir al panel')}
          ${small('Le recomendamos cerrar sesión y volver a ingresar para que se apliquen los nuevos permisos.')}
        `
        : `
          ${p(greeting(name))}
          ${p('Gracias por su interés en trabajar con DobleYo. Por ahora no podemos aprobar su solicitud de caficultor.')}
          ${reason ? infoBox([['Motivo', escMultiline(reason)]]) : ''}
          ${p('Si cree que hay un error o quiere enviar más información, responda este correo y con gusto lo revisamos de nuevo.')}
        `,
    }),
  });

// ─── Pedidos ─────────────────────────────────────────────────────────────────
//
// Los correos de un pedido salen en el idioma con el que se compró
// (customer_orders.lang): 'en' para el sitio en inglés, español en cualquier
// otro caso. Los enlaces llevan al sitio de ese idioma. `hasAccount` dice si el
// cliente tiene cuenta con ese correo: a quien compró como invitado no se le
// invita a entrar a "su cuenta".

/** Fecha larga en hora de Colombia ("1 de octubre de 2026" / "October 1, 2026"). */
function longDate(raw, lang) {
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(raw || '') ? `${raw}T12:00:00` : (raw || Date.now()));
  return d.toLocaleDateString(isEn(lang) ? 'en-US' : 'es-CO', { timeZone: 'America/Bogota', dateStyle: 'long' });
}

function itemsTable(items, lang = 'es') {
  const rows = items
    .map((item) => `
      <tr>
        <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-size:14px;color:${C.espresso};">${esc(item.name)}</td>
        <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-size:14px;color:${C.muted};text-align:center;white-space:nowrap;">× ${esc(item.quantity)}</td>
        <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-size:14px;color:${C.espresso};text-align:right;white-space:nowrap;">${money(item.price * item.quantity, lang)}</td>
      </tr>`)
    .join('');
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 0;">
      ${rows}
    </table>`;
}

function totalsTable({ subtotal, shipping, discount, total }, lang = 'es') {
  const en = isEn(lang);
  const line = (label, value, strong = false) => `
    <tr>
      <td style="padding:4px 0;font-size:${strong ? 16 : 14}px;color:${strong ? C.espresso : C.muted};${strong ? 'font-weight:700;' : ''}">${label}</td>
      <td style="padding:4px 0;font-size:${strong ? 16 : 14}px;color:${strong ? C.caramel : C.espresso};text-align:right;${strong ? 'font-weight:700;' : ''}">${value}</td>
    </tr>`;
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 20px;">
      ${line('Subtotal', money(subtotal, lang))}
      ${discount ? line(en ? 'Discount' : 'Descuento', `−${money(discount, lang)}`) : ''}
      ${line(en ? 'Shipping' : 'Envío', Number(shipping) ? money(shipping, lang) : (en ? 'Free' : 'Gratis'))}
      ${line('Total', money(total, lang), true)}
    </table>`;
}

/**
 * Confirmación de pedido pagado (o contraentrega confirmado).
 * orderData: { orderId (referencia), date, items[{name, quantity, price}], subtotal, shipping, discount?, total, shippingAddress, paymentMethod?, lang? }
 */
export const sendOrderConfirmationEmail = async (email, customerName, orderData) => {
  const { lang } = orderData;
  const en = isEn(lang);
  const ref = encodeURIComponent(orderData.orderId);
  const trackUrl = en ? `${EN_SITE_URL}/confirmation?ref=${ref}` : `${SITE_URL}/confirmacion?ref=${ref}`;
  const isCod = orderData.paymentMethod === 'cod';
  const total = money(orderData.total, lang);
  return sendEmail({
    to: email,
    subject: en ? `Order ${orderData.orderId} confirmed` : `Pedido ${orderData.orderId} confirmado`,
    category: 'order_confirmation',
    idempotencyKey: `order-confirmation/${orderData.orderId}`,
    html: layout({
      lang,
      preheader: en
        ? `We received your order for ${total}. We will let you know when it ships.`
        : `Recibimos su pedido por ${total}. Le avisaremos cuando salga.`,
      heading: en ? 'Thank you for your order!' : '¡Gracias por su compra!',
      body: `
        ${p(greeting(customerName, lang))}
        ${p(en
          ? 'Your order is confirmed. We are preparing it and will email you again with the tracking number as soon as it ships.'
          : 'Su pedido quedó confirmado. Lo estamos preparando y le escribiremos de nuevo con el número de guía apenas salga.')}
        ${infoBox([
          [en ? 'Order' : 'Pedido', esc(orderData.orderId)],
          [en ? 'Date' : 'Fecha', esc(longDate(orderData.date, lang))],
          [en ? 'Payment' : 'Pago', isCod ? (en ? 'Cash on delivery' : 'Contraentrega') : (en ? 'Approved' : 'Aprobado')],
          [en ? 'Ship to' : 'Envío a', esc(orderData.shippingAddress)],
        ])}
        <h2 style="margin:24px 0 0;font-family:${FONT_DISPLAY};font-size:18px;color:${C.espresso};">${en ? 'Summary' : 'Resumen'}</h2>
        ${itemsTable(orderData.items || [], lang)}
        ${totalsTable(orderData, lang)}
        ${isCod ? note(en
          ? `Please have <strong>${total}</strong> ready when your order arrives.`
          : `Recuerde tener disponibles <strong>${total}</strong> al recibir el pedido.`) : ''}
        ${button(trackUrl, en ? 'View my order' : 'Ver mi pedido')}
        ${small(en
          ? 'Something wrong with your order? Reply to this email and we will help.'
          : '¿Algo no está bien con su pedido? Responda este correo y le ayudamos.')}
      `,
    }),
  });
};

// Notificación de despacho (número de guía, transportadora, tracking)
export const sendShippingNotificationEmail = async (email, customerName, shipmentData) => {
  const { reference, guideNumber, deliveryCompanyName, trackingUrl, isCod, collectionValue, lang } = shipmentData;
  const en = isEn(lang);
  return sendEmail({
    to: email,
    subject: en ? `Your order ${reference} is on its way` : `Su pedido ${reference} va en camino`,
    category: 'order_shipped',
    idempotencyKey: `order-shipped/${reference}/${guideNumber || 'sin-guia'}`,
    html: layout({
      lang,
      preheader: en
        ? `Carrier: ${deliveryCompanyName || 'to be confirmed'}. Tracking number: ${guideNumber || 'pending'}.`
        : `Transportadora: ${deliveryCompanyName || 'por confirmar'}. Guía: ${guideNumber || 'pendiente'}.`,
      heading: en ? 'Your order is on its way' : 'Su pedido va en camino',
      body: `
        ${p(greeting(customerName, lang))}
        ${p(en
          ? 'We handed your order to the carrier. Use these details to follow it:'
          : 'Entregamos su pedido a la transportadora. Con estos datos puede seguir el envío:')}
        ${infoBox([
          [en ? 'Order' : 'Pedido', esc(reference)],
          [en ? 'Carrier' : 'Transportadora', esc(deliveryCompanyName || (en ? 'To be confirmed' : 'Por confirmar'))],
          [en ? 'Tracking number' : 'Número de guía', esc(guideNumber || (en ? 'Pending' : 'Pendiente'))],
        ])}
        ${isCod ? note(en
          ? `<strong>Cash on delivery:</strong> please have ${money(collectionValue, lang)} ready when your order arrives.`
          : `<strong>Pago contraentrega:</strong> tenga disponibles ${cop(collectionValue)} al recibir su pedido.`) : ''}
        ${button(trackingUrl || trackingPageUrl(reference, { lang }), en ? 'Track my order' : 'Seguir mi pedido')}
        ${small(en
          ? 'Questions about your delivery? Reply to this email.'
          : 'Si tiene preguntas sobre su envío, responda este correo.')}
      `,
    }),
  });
};

// WhatsApp de servicio al cliente (el mismo del sitio).
const WHATSAPP_URL = process.env.WHATSAPP_URL || 'https://wa.me/573204981580';

/**
 * Novedad en la entrega (intento fallido, dirección con error, no entregable).
 * Le muestra al cliente la dirección registrada para que la confirme o la
 * corrija antes de que el paquete se devuelva. Un correo por novedad distinta.
 * La novedad llega en el texto de la transportadora (en español).
 */
export const sendShippingIssueEmail = async (email, customerName, { reference, guideNumber, deliveryCompanyName, issue, address, lang }) => {
  const en = isEn(lang);
  const trackUrl = trackingPageUrl(reference, { lang });
  return sendEmail({
    to: email,
    subject: en ? `Delivery issue with your order ${reference}` : `Novedad en la entrega de su pedido ${reference}`,
    category: 'order_shipping_issue',
    idempotencyKey: `order-issue/${reference}/${String(issue || 'novedad').slice(0, 60)}`,
    html: layout({
      lang,
      preheader: en
        ? 'The carrier could not deliver your order. Help us confirm your details.'
        : 'La transportadora no pudo entregar su pedido. Ayúdenos a confirmar los datos.',
      heading: en ? 'We need to confirm your delivery' : 'Necesitamos confirmar su entrega',
      body: `
        ${p(greeting(customerName, lang))}
        ${p(en
          ? 'The carrier reported an issue while trying to deliver your order. To keep it from being sent back, please check that the address is complete and that we can reach you.'
          : 'La transportadora reportó una novedad al intentar entregar su pedido. Para que no se devuelva, revise que la dirección esté completa y que podamos comunicarnos con usted.')}
        ${infoBox([
          [en ? 'Order' : 'Pedido', esc(reference)],
          [en ? 'Issue' : 'Novedad', esc(issue || (en ? 'Delivery not completed' : 'Entrega no realizada'))],
          ...(deliveryCompanyName ? [[en ? 'Carrier' : 'Transportadora', esc(deliveryCompanyName)]] : []),
          ...(guideNumber ? [[en ? 'Tracking number' : 'Número de guía', esc(guideNumber)]] : []),
          [en ? 'Address on file' : 'Dirección registrada', esc(address || '')],
        ], 'danger')}
        ${p(en
          ? 'If anything is wrong or missing (apartment, tower, neighborhood or a landmark), message us on WhatsApp or reply to this email and we will sort it out with the carrier.'
          : 'Si algún dato está mal o falta una indicación (apartamento, torre, barrio o punto de referencia), escríbanos por WhatsApp o responda este correo y lo gestionamos con la transportadora.')}
        ${button(WHATSAPP_URL, en ? 'Message us on WhatsApp' : 'Escribir por WhatsApp')}
        ${small(en
          ? `You can also track your order on <a href="${esc(trackUrl)}" style="color:${C.caramel};">this page</a>.`
          : `También puede seguir su pedido en <a href="${esc(trackUrl)}" style="color:${C.caramel};">esta página</a>.`)}
      `,
    }),
  });
};

/** Fecha corta en hora de Colombia ("22 de diciembre" / "December 22"). Acepta fechas de SQLite (UTC). */
function deliveryDate(raw, lang = 'es') {
  if (!raw) return '';
  const text = String(raw);
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(text) ? `${text.replace(' ', 'T')}Z` : text);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(isEn(lang) ? 'en-US' : 'es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'long' });
}

/**
 * La transportadora reporta el pedido como entregado. Pide al cliente que
 * confirme el recibido con un clic (enlace firmado, sin iniciar sesión) o que
 * avise si no le llegó. Un solo correo por pedido.
 */
export const sendOrderDeliveredEmail = async (email, customerName, { reference, guideNumber, deliveryCompanyName, deliveredAt, lang, hasAccount = true }) => {
  const en = isEn(lang);
  const confirmUrl = trackingPageUrl(reference, { lang });
  const hasKey = /[?&](clave|key)=/.test(confirmUrl);
  const carrier = deliveryCompanyName || (en ? 'The carrier' : 'La transportadora');
  const date = deliveryDate(deliveredAt, lang);
  const accountUrl = en ? `${EN_SITE_URL}/account#orders` : `${SITE_URL}/cuenta#pedidos`;
  const link = (href, label) => `<a href="${esc(href)}" style="color:${C.caramel};">${label}</a>`;

  const closing = en
    ? (hasAccount
      ? `We hope you enjoy every cup. Once you have tried it, tell us what you think in ${link(accountUrl, 'your account')}.`
      : 'We hope you enjoy every cup. Once you have tried it, reply to this email and tell us what you think.')
    : (hasAccount
      ? `Esperamos que disfrute cada taza. Cuando lo pruebe, cuéntenos qué le pareció en ${link(accountUrl, 'su cuenta')}.`
      : 'Esperamos que disfrute cada taza. Cuando lo pruebe, responda este correo y cuéntenos qué le pareció.');

  return sendEmail({
    to: email,
    subject: en ? `Your order ${reference} was delivered` : `Su pedido ${reference} fue entregado`,
    category: 'order_delivered',
    idempotencyKey: `order-delivered/${reference}`,
    html: layout({
      lang,
      preheader: en ? 'Confirm with one click that you have it.' : 'Confírmenos con un clic si ya lo tiene en sus manos.',
      heading: en ? 'Your order was delivered' : 'Su pedido fue entregado',
      body: `
        ${p(greeting(customerName, lang))}
        ${p(en
          ? `${esc(carrier)} reports your order as delivered${date ? ` on ${esc(date)}` : ''}.`
          : `${esc(carrier)} reporta su pedido como entregado${date ? ` el ${esc(date)}` : ''}.`)}
        ${infoBox([
          [en ? 'Order' : 'Pedido', esc(reference)],
          ...(deliveryCompanyName ? [[en ? 'Carrier' : 'Transportadora', esc(deliveryCompanyName)]] : []),
          ...(guideNumber ? [[en ? 'Tracking number' : 'Número de guía', esc(guideNumber)]] : []),
        ], 'success')}
        ${hasKey
          ? p(en
            ? 'Do you have it? Confirm with one click. If it did not arrive, let us know from the same link and we will sort it out with the carrier.'
            : '¿Ya lo tiene en sus manos? Confírmelo con un clic. Si no le llegó, avísenos desde el mismo enlace y lo resolvemos con la transportadora.')
          : p(en
            ? 'If it did not arrive, let us know and we will sort it out with the carrier.'
            : 'Si no le llegó, avísenos y lo resolvemos con la transportadora.')}
        ${button(confirmUrl, hasKey ? (en ? 'Confirm I received it' : 'Confirmar que lo recibí') : (en ? 'View my order' : 'Ver mi pedido'))}
        ${small(en
          ? `Still waiting for it? Message us on ${link(WHATSAPP_URL, 'WhatsApp')} or reply to this email.`
          : `¿No lo ha recibido? Escríbanos por ${link(WHATSAPP_URL, 'WhatsApp')} o responda este correo.`)}
        ${small(closing)}
      `,
    }),
  });
};

// Textos de los cambios de estado. `hasAccount`: el cliente tiene cuenta con
// ese correo; si compró como invitado no se le manda a "su cuenta" a reseñar.
const ORDER_STATUS_COPY = {
  es: {
    delivered: {
      subject: (ref) => `Su pedido ${ref} fue entregado`,
      heading: 'Pedido entregado',
      preheader: 'Esperamos que disfrute su café.',
      tone: 'success',
      body: ({ hasAccount }) => `
        ${p('La transportadora reporta su pedido como entregado. Esperamos que disfrute cada taza.')}
        ${p(hasAccount
          ? 'Si tiene un minuto, cuéntenos qué le pareció: su reseña ayuda a otros a elegir.'
          : 'Si tiene un minuto, responda este correo y cuéntenos qué le pareció.')}
      `,
      cta: ({ hasAccount }) => (hasAccount
        ? [`${SITE_URL}/cuenta#pedidos`, 'Dejar una reseña']
        : [`${SITE_URL}/tienda`, 'Volver a la tienda']),
    },
    cancelled: {
      subject: (ref) => `Su pedido ${ref} fue cancelado`,
      heading: 'Pedido cancelado',
      preheader: 'Le contamos qué sigue.',
      tone: 'danger',
      body: () => `
        ${p('Su pedido fue cancelado. Si ya se había realizado un cobro, el reembolso se procesa por el mismo medio de pago; el tiempo en verse reflejado depende de su banco.')}
        ${p('Si usted no pidió la cancelación o tiene dudas, responda este correo.')}
      `,
      cta: () => [`${SITE_URL}/tienda`, 'Volver a la tienda'],
    },
    refunded: {
      subject: (ref) => `Reembolso del pedido ${ref}`,
      heading: 'Reembolso procesado',
      preheader: 'Su dinero va de regreso.',
      tone: 'neutral',
      body: () => `
        ${p('Procesamos el reembolso de su pedido por el mismo medio de pago que usó. Según su banco, puede tardar entre 5 y 15 días hábiles en verse reflejado.')}
      `,
      cta: () => null,
    },
  },
  en: {
    delivered: {
      subject: (ref) => `Your order ${ref} was delivered`,
      heading: 'Order delivered',
      preheader: 'We hope you enjoy your coffee.',
      tone: 'success',
      body: ({ hasAccount }) => `
        ${p('The carrier reports your order as delivered. We hope you enjoy every cup.')}
        ${p(hasAccount
          ? 'If you have a minute, tell us what you think: your review helps others choose.'
          : 'If you have a minute, reply to this email and tell us what you think.')}
      `,
      cta: ({ hasAccount }) => (hasAccount
        ? [`${EN_SITE_URL}/account#orders`, 'Leave a review']
        : [`${EN_SITE_URL}/shop`, 'Back to the shop']),
    },
    cancelled: {
      subject: (ref) => `Your order ${ref} was cancelled`,
      heading: 'Order cancelled',
      preheader: 'Here is what happens next.',
      tone: 'danger',
      body: () => `
        ${p('Your order was cancelled. If you were already charged, the refund goes back to the same payment method; how long it takes to show depends on your bank.')}
        ${p('If you did not ask for the cancellation or have questions, reply to this email.')}
      `,
      cta: () => [`${EN_SITE_URL}/shop`, 'Back to the shop'],
    },
    refunded: {
      subject: (ref) => `Refund for order ${ref}`,
      heading: 'Refund processed',
      preheader: 'Your money is on its way back.',
      tone: 'neutral',
      body: () => `
        ${p('We refunded your order to the same payment method you used. Depending on your bank, it can take 5 to 15 business days to show.')}
      `,
      cta: () => null,
    },
  },
};

/** Cambio de estado del pedido. Solo aplica para 'delivered', 'cancelled' y 'refunded'. */
export const sendOrderStatusEmail = async (email, customerName, { reference, status, total, lang, hasAccount = true }) => {
  const en = isEn(lang);
  const copy = ORDER_STATUS_COPY[en ? 'en' : 'es'][status];
  if (!copy) return { success: false, skipped: true, error: `Estado sin correo: ${status}` };
  const cta = copy.cta({ hasAccount });
  return sendEmail({
    to: email,
    subject: copy.subject(reference),
    category: `order_${status}`,
    idempotencyKey: `order-status/${reference}/${status}`,
    html: layout({
      lang,
      preheader: copy.preheader,
      heading: copy.heading,
      body: `
        ${p(greeting(customerName, lang))}
        ${infoBox([[en ? 'Order' : 'Pedido', esc(reference)], ...(total ? [['Total', money(total, lang)]] : [])], copy.tone)}
        ${copy.body({ hasAccount })}
        ${cta ? button(cta[0], cta[1]) : ''}
      `,
    }),
  });
};

// ─── Suscripciones ───────────────────────────────────────────────────────────

// Salen en el idioma con el que se creó la suscripción (subscriptions.lang).
export const sendSubscriptionChargeFailedEmail = async (email, customerName, { reference, amount, failedAttempts, suspended, lang }) => {
  const en = isEn(lang);
  const T = en
    ? {
        subject: suspended ? 'Your subscription is on hold' : "We couldn't charge your subscription",
        preheader: suspended ? 'Update your payment method to reactivate it.' : "We'll try again soon.",
        heading: suspended ? 'Subscription on hold' : 'Charge not approved',
        lead: suspended
          ? 'We tried to charge your subscription several times without success, so we put it on hold to stop retrying your card.'
          : "Your bank didn't approve the charge for this cycle of your subscription. We'll try again in the next few days.",
        labels: ['Subscription', 'Amount', 'Attempts'],
        causes: 'The most common causes are insufficient funds, an expired card or a block on online purchases. To change your card, reply to this email and we will help you.',
        cta: 'View my subscription',
        url: `${EN_SITE_URL}/account`,
      }
    : {
        subject: suspended ? 'Su suscripción quedó en pausa' : 'No pudimos cobrar su suscripción',
        preheader: suspended ? 'Actualice su medio de pago para reactivarla.' : 'Volveremos a intentarlo pronto.',
        heading: suspended ? 'Suscripción en pausa' : 'Cobro no aprobado',
        lead: suspended
          ? 'Intentamos cobrar su suscripción varias veces sin éxito, así que la pusimos en pausa para no seguir intentando con su tarjeta.'
          : 'Su banco no aprobó el cobro de este ciclo de su suscripción. Lo intentaremos de nuevo en los próximos días.',
        labels: ['Suscripción', 'Valor', 'Intentos'],
        causes: 'Las causas más comunes son fondos insuficientes, una tarjeta vencida o un bloqueo de compras en línea. Para cambiar de tarjeta, responda este correo y le ayudamos.',
        cta: 'Ver mi suscripción',
        url: `${SITE_URL}/cuenta`,
      };
  return sendEmail({
    to: email,
    subject: T.subject,
    category: 'subscription_charge_failed',
    idempotencyKey: `subscription-failed/${reference}/${failedAttempts}`,
    html: layout({
      lang,
      preheader: T.preheader,
      heading: T.heading,
      body: `
        ${p(greeting(customerName, lang))}
        ${p(T.lead)}
        ${infoBox([
          [T.labels[0], esc(reference)],
          [T.labels[1], money(amount, lang)],
          [T.labels[2], esc(failedAttempts)],
        ], 'danger')}
        ${p(T.causes)}
        ${button(T.url, T.cta)}
      `,
    }),
  });
};

export const sendSubscriptionCancelledEmail = async (email, customerName, { reference, productName, lang }) => {
  const en = isEn(lang);
  return sendEmail({
    to: email,
    subject: en ? 'Your subscription was cancelled' : 'Su suscripción fue cancelada',
    category: 'subscription_cancelled',
    idempotencyKey: `subscription-cancelled/${reference}`,
    html: layout({
      lang,
      preheader: en ? 'There will be no more charges.' : 'No haremos más cobros.',
      heading: en ? 'Subscription cancelled' : 'Suscripción cancelada',
      body: en
        ? `
        ${p(greeting(customerName, lang))}
        ${p('We confirm that your subscription has been cancelled. Your card will not be charged again. Orders that were already paid will be delivered as usual.')}
        ${infoBox([['Subscription', esc(reference)], ...(productName ? [['Coffee', esc(productName)]] : [])])}
        ${p('Thank you for letting us be part of your mornings. If you want to come back, you can subscribe again anytime.')}
        ${button(`${EN_SITE_URL}/subscription`, 'View subscriptions')}
      `
        : `
        ${p(greeting(customerName))}
        ${p('Confirmamos la cancelación de su suscripción. No se harán más cobros a su tarjeta. Los pedidos que ya estaban pagos se entregan con normalidad.')}
        ${infoBox([['Suscripción', esc(reference)], ...(productName ? [['Café', esc(productName)]] : [])])}
        ${p('Gracias por dejarnos acompañar sus mañanas. Si quiere volver, puede suscribirse de nuevo cuando quiera.')}
        ${button(`${SITE_URL}/suscripcion`, 'Ver suscripciones')}
      `,
    }),
  });
};

// ─── Contacto ────────────────────────────────────────────────────────────────

// Mensaje del formulario de contacto (al equipo)
export const sendContactFormEmail = async (contactData) =>
  sendEmail({
    to: ADMIN_EMAIL,
    replyTo: contactData.email,
    subject: `Nuevo mensaje de contacto: ${String(contactData.name).slice(0, 80)}`,
    category: 'contact_internal',
    ignoreSuppression: true,
    html: layout({
      preheader: String(contactData.subject || '').slice(0, 120),
      heading: 'Nuevo mensaje de contacto',
      body: `
        ${infoBox([
          ['Nombre', esc(contactData.name)],
          ['Correo', `<a href="mailto:${esc(contactData.email)}" style="color:${C.caramel};">${esc(contactData.email)}</a>`],
          ['Teléfono', esc(contactData.phone || 'No indicado')],
          ['Asunto', esc(contactData.subject)],
        ])}
        <h2 style="margin:24px 0 8px;font-family:${FONT_DISPLAY};font-size:18px;color:${C.espresso};">Mensaje</h2>
        ${p(escMultiline(contactData.message))}
        ${small(`Recibido: ${esc(new Date().toLocaleString('es-CO', { timeZone: 'America/Bogota' }))}${contactData.ip ? ` · IP: ${esc(contactData.ip)}` : ''}<br>Responda este correo para contestarle directamente.`)}
      `,
    }),
  });

// Acuse de recibo al cliente que escribió por el formulario
export const sendContactAcknowledgementEmail = async (email, name, subject) =>
  sendEmail({
    to: email,
    subject: 'Recibimos su mensaje',
    category: 'contact_ack',
    html: layout({
      preheader: 'Le responderemos pronto.',
      heading: 'Recibimos su mensaje',
      body: `
        ${p(greeting(name))}
        ${p('Gracias por escribirnos. Su mensaje llegó a nuestro equipo y le responderemos en un plazo de 1 a 2 días hábiles.')}
        ${subject ? infoBox([['Asunto', esc(subject)]]) : ''}
        ${small('Si necesita agregar algo, puede responder directamente este correo.')}
      `,
    }),
  });

// Respuesta del equipo a un mensaje de contacto
export const sendContactReplyEmail = async (email, clientName, replyMessage) =>
  sendEmail({
    to: email,
    subject: 'Respuesta a su mensaje · DobleYo Café',
    category: 'contact_reply',
    html: layout({
      preheader: String(replyMessage || '').slice(0, 120),
      heading: 'Respuesta a su mensaje',
      body: `
        ${p(greeting(clientName))}
        ${p(escMultiline(replyMessage))}
        ${small('Si tiene más preguntas, responda este correo.')}
      `,
    }),
  });

// ─── Boletín ─────────────────────────────────────────────────────────────────

const unsubscribePageUrl = (token, lang = 'es') =>
  `${isEn(lang) ? `${EN_SITE_URL}/unsubscribe` : `${SITE_URL}/desuscribirse`}${token ? `?token=${encodeURIComponent(token)}` : ''}`;

/**
 * Cabeceras List-Unsubscribe (RFC 8058). Gmail y Yahoo las exigen a remitentes
 * masivos: muestran el botón "Cancelar suscripción" junto al remitente y hacen
 * un POST de un clic al endpoint.
 */
function unsubscribeHeaders(token) {
  if (!token) return undefined;
  return {
    'List-Unsubscribe': `<${SITE_URL}/api/emails/newsletter/unsubscribe?token=${encodeURIComponent(token)}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

const unsubscribeFooter = (token, lang = 'es') => (isEn(lang)
  ? `You are receiving this email because you subscribed to the DobleYo Café newsletter.<br><a href="${unsubscribePageUrl(token, lang)}" style="color:${C.muted};">Unsubscribe</a>`
  : `Recibe este correo porque se suscribió al boletín de DobleYo Café.<br><a href="${unsubscribePageUrl(token)}" style="color:${C.muted};">Darse de baja</a>`);

// Bienvenida al boletín con el código de descuento, en el idioma del sitio donde
// se inscribió (newsletter_subscribers.lang).
export const sendNewsletterWelcomeEmail = async (email, unsubscribeToken, lang = 'es') => {
  const en = isEn(lang);
  const codeBox = (label) => `
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
          <tr><td align="center" style="background:${C.caramelTint};border:2px dashed ${C.caramel};border-radius:12px;padding:22px;">
            <div style="font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:${C.muted};">${label}</div>
            <div style="margin-top:6px;font-family:${FONT_DISPLAY};font-size:32px;font-weight:700;letter-spacing:.12em;color:${C.espresso};">PRIMERA10</div>
          </td></tr>
        </table>`;
  return sendEmail({
    to: email,
    subject: en ? 'Your 10% off at DobleYo Café' : 'Tu 10% de descuento en DobleYo Café',
    category: 'newsletter_welcome',
    headers: unsubscribeHeaders(unsubscribeToken),
    html: layout({
      lang,
      preheader: en ? 'Your code PRIMERA10 is waiting for you.' : 'Tu código PRIMERA10 te espera.',
      heading: en ? 'Thanks for subscribing!' : '¡Gracias por suscribirte!',
      body: en
        ? `
        ${p("You're now part of the DobleYo family. As a welcome gift, here is your code for <strong>10% off</strong> your first order:")}
        ${codeBox('Your code')}
        ${p('Apply it at checkout. It is valid for your first order.')}
        ${button(`${EN_SITE_URL}/shop`, 'Go to the shop')}
        ${small("We'll write to you about new coffees, recipes and launches. No spam.")}
      `
        : `
        ${p('Ya eres parte de la familia DobleYo. Como regalo de bienvenida, aquí está tu código para obtener <strong>10% de descuento</strong> en tu primera compra:')}
        ${codeBox('Tu código')}
        ${p('Aplícalo al finalizar tu compra. Es válido para tu primer pedido.')}
        ${button(`${SITE_URL}/tienda`, 'Ir a la tienda')}
        ${small('Te escribiremos sobre nuevos cafés, recetas y lanzamientos. Nada de spam.')}
      `,
      footer: unsubscribeFooter(unsubscribeToken, lang),
    }),
  });
};

/** Convierte el texto plano de una campaña en párrafos HTML escapados. */
function campaignBodyToHtml(text) {
  return String(text || '')
    .trim()
    .split(/\n{2,}/)
    .map((para) => p(escMultiline(para)))
    .join('');
}

function campaignHtml({ heading, preheader, body, ctaLabel, ctaUrl }, token) {
  return layout({
    preheader: preheader || '',
    heading: esc(heading),
    body: `${campaignBodyToHtml(body)}${ctaLabel && ctaUrl ? button(ctaUrl, ctaLabel) : ''}`,
    footer: unsubscribeFooter(token),
  });
}

/**
 * Envía una campaña del boletín a una lista de suscriptores, en lotes de 100
 * (límite de la API batch de Resend). Cada destinatario recibe su propio enlace
 * de baja y sus cabeceras List-Unsubscribe.
 *
 * @param {{subject, heading, preheader?, body, ctaLabel?, ctaUrl?}} campaign
 *   `body` es texto plano: los párrafos se separan con una línea en blanco.
 * @param {{email, unsubscribe_token}[]} subscribers
 * @param {string} campaignId  Identificador estable para la idempotencia de cada lote.
 */
export async function sendNewsletterCampaign(campaign, subscribers, campaignId) {
  const result = { sent: 0, failed: 0, skipped: 0, mock: !resend };

  // Excluir suprimidos de una sola consulta en vez de una por destinatario.
  let suppressed = new Set();
  try {
    const r = await query('SELECT email FROM email_suppressions');
    suppressed = new Set(r.rows.map((row) => String(row.email).toLowerCase()));
  } catch { /* tabla sin migrar: se envía a todos */ }

  const targets = subscribers.filter((s) => {
    if (suppressed.has(String(s.email).toLowerCase())) { result.skipped++; return false; }
    return true;
  });

  for (let i = 0; i < targets.length; i += BATCH_SIZE) {
    const chunk = targets.slice(i, i + BATCH_SIZE);
    const payload = chunk.map((s) => {
      const html = campaignHtml(campaign, s.unsubscribe_token);
      return {
        from: `${FROM_NAME} <${FROM_EMAIL}>`,
        to: [s.email],
        subject: campaign.subject,
        html,
        text: htmlToText(html),
        replyTo: REPLY_TO,
        headers: unsubscribeHeaders(s.unsubscribe_token),
        tags: [{ name: 'category', value: 'newsletter_campaign' }],
      };
    });

    if (!resend) {
      logger.info({ count: chunk.length, subject: campaign.subject }, '[email:mock] Lote de campaña simulado');
      result.sent += chunk.length;
      continue;
    }

    try {
      const { error } = await resend.batch.send(payload, { idempotencyKey: `campaign/${campaignId}/${i / BATCH_SIZE}` });
      if (error) {
        logger.error({ error, batch: i / BATCH_SIZE }, '[email] Resend rechazó un lote de la campaña');
        result.failed += chunk.length;
      } else {
        result.sent += chunk.length;
      }
    } catch (err) {
      logger.error({ err, batch: i / BATCH_SIZE }, '[email] Error de red enviando lote de campaña');
      result.failed += chunk.length;
    }

    // Respetar el límite de peticiones por segundo de Resend entre lotes.
    if (i + BATCH_SIZE < targets.length) await new Promise((r) => setTimeout(r, 600));
  }

  return result;
}

/** Vista previa de una campaña (para el panel de administración). */
export const renderCampaignPreview = (campaign) => campaignHtml(campaign, 'vista-previa');
