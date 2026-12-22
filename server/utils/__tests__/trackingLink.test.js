// Clave firmada del enlace de seguimiento y URLs de la página pública.
import { describe, it, expect, afterEach } from 'vitest';
import { receiptToken, verifyReceiptToken, trackingPageUrl } from '../trackingLink.js';

const REF = 'DY-1734567890123-AB12CD34EF';
const saved = { ...process.env };

afterEach(() => {
    process.env.RECEIPT_LINK_SECRET = saved.RECEIPT_LINK_SECRET;
    process.env.JWT_SECRET = saved.JWT_SECRET;
    process.env.SITE_BASE_URL = saved.SITE_BASE_URL;
    for (const k of ['RECEIPT_LINK_SECRET', 'JWT_SECRET', 'SITE_BASE_URL']) {
        if (saved[k] === undefined) delete process.env[k];
    }
});

describe('receiptToken y verifyReceiptToken', () => {
    it('la clave es estable por pedido y distinta entre pedidos', () => {
        process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
        const a = receiptToken(REF);
        expect(a).toMatch(/^[A-Za-z0-9_-]{32}$/);
        expect(receiptToken(REF)).toBe(a);
        expect(receiptToken('DY-1734567890124-AB12CD34EF')).not.toBe(a);
    });

    it('verifica solo la clave de ese pedido', () => {
        process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
        const token = receiptToken(REF);
        expect(verifyReceiptToken(REF, token)).toBe(true);
        expect(verifyReceiptToken('DY-1734567890124-AB12CD34EF', token)).toBe(false);
        expect(verifyReceiptToken(REF, token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A'))).toBe(false);
        expect(verifyReceiptToken(REF, 'corta')).toBe(false);
        expect(verifyReceiptToken(REF, undefined)).toBe(false);
    });

    it('cambia si cambia el secreto', () => {
        process.env.RECEIPT_LINK_SECRET = 'uno';
        const a = receiptToken(REF);
        process.env.RECEIPT_LINK_SECRET = 'dos';
        expect(receiptToken(REF)).not.toBe(a);
    });

    it('sin secreto no hay clave', () => {
        delete process.env.RECEIPT_LINK_SECRET;
        delete process.env.JWT_SECRET;
        expect(receiptToken(REF)).toBeNull();
        expect(verifyReceiptToken(REF, 'x'.repeat(32))).toBe(false);
    });
});

describe('trackingPageUrl', () => {
    it('en español apunta a /rastrea-tu-envio con numero y clave', () => {
        process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
        process.env.SITE_BASE_URL = 'https://dobleyo.cafe/';
        const url = new URL(trackingPageUrl(REF));
        expect(url.origin + url.pathname).toBe('https://dobleyo.cafe/rastrea-tu-envio');
        expect(url.searchParams.get('numero')).toBe(REF);
        expect(url.searchParams.get('clave')).toBe(receiptToken(REF));
    });

    it('en inglés apunta a en.dobleyo.cafe/track con number y key', () => {
        process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
        const url = new URL(trackingPageUrl(REF, { lang: 'en' }));
        expect(url.origin + url.pathname).toBe('https://en.dobleyo.cafe/track');
        expect(url.searchParams.get('number')).toBe(REF);
        expect(url.searchParams.get('key')).toBe(receiptToken(REF));
    });

    it('sin secreto enlaza solo a la consulta del estado', () => {
        delete process.env.RECEIPT_LINK_SECRET;
        delete process.env.JWT_SECRET;
        const url = new URL(trackingPageUrl(REF));
        expect(url.searchParams.get('numero')).toBe(REF);
        expect(url.searchParams.has('clave')).toBe(false);
    });

    it('rechaza sin lanzar una clave con caracteres no ASCII del mismo largo', () => {
        const ref = 'DY-1734567890123-AB12CD34EF';
        expect(verifyReceiptToken(ref, 'é' + 'a'.repeat(31))).toBe(false);
    });
});
