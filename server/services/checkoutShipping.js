import crypto from 'crypto';
import { logger } from '../logger.js';
import { isEnviaConfigured, quoteEnvia } from './envia.js';
import { findMunicipality } from '../utils/coLocations.js';

/**
 * Costo de envío que paga el cliente en el checkout.
 *
 * - Desde FREE_SHIPPING_FROM_COP (después del cupón) el envío es gratis.
 * - Si no, se cotiza con Envia.com al DANE del destino y se cobra la oferta más
 *   barata (más la comisión de recaudo si es contraentrega).
 * - Si Envia no está configurado, no responde o no tiene cobertura, se cobra la
 *   tarifa fija FLAT_SHIPPING_COP para no bloquear la venta.
 *
 * El precio mostrado viaja firmado (HMAC) del checkout al POST /api/orders, así
 * el cliente paga exactamente lo que vio y el servidor no confía en un número
 * que venga del navegador. El token también lleva la oferta elegida
 * (transportadora, servicio y días) para que el pedido la guarde y /admin/envios
 * genere la guía con la misma.
 */

export const FREE_SHIPPING_FROM_COP = 120000;
export const FLAT_SHIPPING_COP = 12000;

// Misma caja que /admin/envios propone por defecto: lo cotizado en el checkout
// es lo que después cuesta la guía.
const BOX_CM = { width: 15, length: 30, height: 15 };
// Peso supuesto por unidad cuando el producto no tiene peso en la BD.
const FALLBACK_ITEM_KG = 0.5;
const MIN_WEIGHT_KG = 0.5;
const QUOTE_TTL_MS = 30 * 60 * 1000;
const CACHE_TTL_MS = 30 * 60 * 1000;

const WEIGHT_UNIT_TO_KG = { g: 0.001, kg: 1, ml: 0.001, l: 1, unidad: 0 };

const cache = new Map();

function signingKey() {
    return process.env.SHIPPING_QUOTE_SECRET || process.env.JWT_SECRET || '';
}

/** Peso del paquete en kg a partir de [{ productId, quantity }] y las filas de products. */
export function packageWeightKg(items, products) {
    const byId = new Map(products.map((p) => [String(p.id), p]));
    let kg = 0;
    for (const item of items) {
        const product = byId.get(String(item.productId));
        const qty = Number(item.quantity) || 0;
        const weight = Number(product?.weight);
        if (!product || !(weight > 0)) {
            kg += FALLBACK_ITEM_KG * qty;
            continue;
        }
        kg += weight * (WEIGHT_UNIT_TO_KG[product.weight_unit || 'g'] ?? 0.001) * qty;
    }
    return Math.max(MIN_WEIGHT_KG, Math.round(kg * 100) / 100);
}

function roundUpTo100(n) {
    return Math.ceil(n / 100) * 100;
}

function payload({ daneCode, weightKg, isCod, cost }) {
    return `${daneCode}|${Math.round(weightKg * 1000)}|${isCod ? 1 : 0}|${cost}`;
}

function sign(data, expiresAt) {
    return crypto.createHmac('sha256', signingKey()).update(`${data}|${expiresAt}`).digest('base64url');
}

// Oferta elegida, compacta para que el token quepa en el pedido.
function encodeCarrier(carrier) {
    if (!carrier?.carrierId) return '';
    const data = { i: String(carrier.carrierId).slice(0, 80), n: String(carrier.carrierName || '').slice(0, 80) };
    if (Number(carrier.etaDays) > 0) data.e = Math.round(Number(carrier.etaDays));
    return Buffer.from(JSON.stringify(data)).toString('base64url');
}

function decodeCarrier(meta) {
    if (!meta) return null;
    try {
        const data = JSON.parse(Buffer.from(meta, 'base64url').toString('utf8'));
        if (!data?.i) return null;
        return { carrierId: String(data.i), carrierName: data.n ? String(data.n) : null, etaDays: Number(data.e) > 0 ? Number(data.e) : null };
    } catch {
        return null;
    }
}

/**
 * Token `costo.vence.firma[.oferta]`. La oferta ({ carrierId, carrierName,
 * etaDays }) es opcional y entra en la firma.
 */
export function signQuote(quote, now = Date.now()) {
    const expiresAt = now + QUOTE_TTL_MS;
    const meta = encodeCarrier(quote.carrier);
    const data = payload(quote) + (meta ? `|${meta}` : '');
    return `${quote.cost}.${expiresAt}.${sign(data, expiresAt)}${meta ? `.${meta}` : ''}`;
}

/**
 * Lee un token que corresponda a este destino/peso/pago. Devuelve
 * { cost, carrier } (carrier puede ser null) o null si no es válido.
 */
export function readQuoteToken(token, { daneCode, weightKg, isCod }, now = Date.now()) {
    if (!token || !signingKey()) return null;
    const [costStr, expStr, mac, meta = ''] = String(token).split('.');
    const cost = Number(costStr);
    const expiresAt = Number(expStr);
    if (!Number.isInteger(cost) || cost < 0 || !Number.isFinite(expiresAt) || expiresAt < now || !mac) return null;
    const data = payload({ daneCode, weightKg, isCod, cost }) + (meta ? `|${meta}` : '');
    const expected = Buffer.from(sign(data, expiresAt));
    const given = Buffer.from(mac);
    if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;
    return { cost, carrier: decodeCarrier(meta) };
}

/** Devuelve el costo firmado si el token corresponde a este destino/peso/pago; si no, null. */
export function verifyQuoteToken(token, opts, now = Date.now()) {
    const read = readQuoteToken(token, opts, now);
    return read ? read.cost : null;
}

/**
 * Cotiza el envío pagado (sin aplicar el umbral de envío gratis).
 * Devuelve { cost, source: 'envia' | 'flat', carrier, carrierId, etaDays }.
 */
export async function quoteCheckoutShipping({ daneCode, weightKg, isCod = false, collectionCop = 0, declaredValueCop = 0 }) {
    const flat = { cost: FLAT_SHIPPING_COP, source: 'flat', carrier: null, carrierId: null, etaDays: null };
    const origin = process.env.ENVIA_ORIGIN_DANE || process.env.MIPAQUETE_ORIGIN_DANE;
    if (!isEnviaConfigured() || !origin || !findMunicipality(daneCode)) return flat;

    const key = `${daneCode}|${Math.round(weightKg * 1000)}|${isCod ? Math.round(collectionCop / 10000) : 0}`;
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) return hit.value;

    try {
        const offers = await quoteEnvia({
            originDaneCode: origin,
            destinyDaneCode: daneCode,
            weightKg,
            ...BOX_CM,
            declaredValue: Math.max(10000, declaredValueCop || collectionCop),
            codAmount: isCod ? collectionCop : 0,
        });
        const priced = offers
            .map((o) => ({ ...o, total: o.shippingCost + (isCod ? o.codCost : 0) }))
            .filter((o) => o.total > 0)
            .sort((a, b) => a.total - b.total);
        if (!priced.length) {
            logger.warn({ daneCode, weightKg, isCod }, '[Checkout] Envia sin ofertas, se cobra tarifa fija');
            return flat;
        }
        const best = priced[0];
        const value = {
            cost: roundUpTo100(best.total),
            source: 'envia',
            carrier: best.deliveryCompanyName,
            carrierId: best.deliveryCompanyId,
            etaDays: best.shippingTime ? Math.max(1, Math.round(best.shippingTime / 1440)) : null,
        };
        cache.set(key, { value, expiresAt: Date.now() + CACHE_TTL_MS });
        return value;
    } catch (err) {
        logger.warn({ err: err.message, daneCode }, '[Checkout] Falló la cotización con Envia, se cobra tarifa fija');
        return flat;
    }
}

/** Oferta de Envia en el formato que guarda el pedido (null con tarifa fija). */
export function carrierFromQuote(quote) {
    if (!quote || quote.source !== 'envia' || !quote.carrierId) return null;
    return { carrierId: quote.carrierId, carrierName: quote.carrier || null, etaDays: quote.etaDays || null };
}

/**
 * Envío de un pedido en COP. Usa el token firmado si coincide; si no, cotiza.
 * Devuelve { shipping, source, quote }: quote es la oferta de Envia que vio el
 * cliente ({ carrierId, carrierName, etaDays, cost }) o null. Con envío gratis
 * shipping es 0, pero quote conserva lo que cuesta la guía.
 */
export async function resolveOrderShipping({ discountedSubtotal, daneCode, items, products, isCod, quoteToken }) {
    const free = discountedSubtotal >= FREE_SHIPPING_FROM_COP;
    if (!daneCode) return { shipping: free ? 0 : FLAT_SHIPPING_COP, source: free ? 'free' : 'flat', quote: null };

    const weightKg = packageWeightKg(items, products);
    const signed = readQuoteToken(quoteToken, { daneCode, weightKg, isCod });
    const signedQuote = signed?.carrier ? { ...signed.carrier, cost: signed.cost } : null;
    if (free) return { shipping: 0, source: 'free', quote: signedQuote };
    if (signed) return { shipping: signed.cost, source: 'quote', quote: signedQuote };

    const quote = await quoteCheckoutShipping({
        daneCode, weightKg, isCod,
        collectionCop: discountedSubtotal + FLAT_SHIPPING_COP,
        declaredValueCop: discountedSubtotal,
    });
    const carrier = carrierFromQuote(quote);
    return { shipping: quote.cost, source: quote.source, quote: carrier ? { ...carrier, cost: quote.cost } : null };
}
