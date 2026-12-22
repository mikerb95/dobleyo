// Enlaces a la página pública de seguimiento (/rastrea-tu-envio y /en/track)
// con la clave firmada que permite confirmar el recibido sin iniciar sesión.
//
// La clave es un HMAC-SHA256 de la referencia del pedido: sirve solo para ese
// pedido y solo para ver el estado y responder si llegó. No da acceso a datos
// personales. El secreto es RECEIPT_LINK_SECRET; si no está, se deriva de
// JWT_SECRET con una etiqueta propia (separación de dominio). Sin ninguno de
// los dos no hay clave y los correos enlazan solo a la consulta del estado.
import crypto from 'crypto';

const KEY_LENGTH = 32; // caracteres base64url (192 bits)

function signingKey() {
    const base = process.env.RECEIPT_LINK_SECRET || process.env.JWT_SECRET;
    if (!base) return null;
    return crypto.createHmac('sha256', base).update('dobleyo:receipt-link:v1').digest();
}

/** Clave de recibido para una referencia de pedido, o null si no hay secreto. */
export function receiptToken(reference) {
    const key = signingKey();
    if (!key || !reference) return null;
    return crypto.createHmac('sha256', key).update(String(reference)).digest('base64url').slice(0, KEY_LENGTH);
}

/** Compara en tiempo constante la clave recibida con la esperada. */
export function verifyReceiptToken(reference, token) {
    const expected = receiptToken(reference);
    if (!expected || typeof token !== 'string') return false;
    // Se comparan bytes: un carácter no ASCII ocupa más de uno y timingSafeEqual
    // lanza un error si los largos no coinciden.
    const given = Buffer.from(token);
    const wanted = Buffer.from(expected);
    if (given.length !== wanted.length) return false;
    return crypto.timingSafeEqual(given, wanted);
}

/**
 * URL de seguimiento de un pedido, con la clave si hay secreto.
 * ES: https://dobleyo.cafe/rastrea-tu-envio?numero=DY-...&clave=...
 * EN: https://en.dobleyo.cafe/track?number=DY-...&key=...
 */
export function trackingPageUrl(reference, { lang = 'es' } = {}) {
    const token = receiptToken(reference);
    if (lang === 'en') {
        const url = new URL('https://en.dobleyo.cafe/track');
        url.searchParams.set('number', reference);
        if (token) url.searchParams.set('key', token);
        return url.toString();
    }
    const site = (process.env.SITE_BASE_URL || 'https://dobleyo.cafe').replace(/\/$/, '');
    const url = new URL(`${site}/rastrea-tu-envio`);
    url.searchParams.set('numero', reference);
    if (token) url.searchParams.set('clave', token);
    return url.toString();
}
