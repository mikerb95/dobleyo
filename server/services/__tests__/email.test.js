// Tests del servicio de correo (server/services/email.js) con Resend simulado.

import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';

const mocks = vi.hoisted(() => ({
    query: vi.fn(),
    send: vi.fn(),
    batchSend: vi.fn(),
}));

vi.mock('../../db.js', () => ({ query: mocks.query }));
vi.mock('resend', () => ({
    Resend: class {
        emails = { send: mocks.send };
        batch = { send: mocks.batchSend };
    },
}));

let email;

beforeAll(async () => {
    process.env.RESEND_API_KEY = 're_test';
    email = await import('../email.js');
});

beforeEach(() => {
    vi.clearAllMocks();
    mocks.query.mockResolvedValue({ rows: [] }); // nadie suprimido
    mocks.send.mockResolvedValue({ data: { id: 'em_1' }, error: null });
    mocks.batchSend.mockResolvedValue({ data: { data: [] }, error: null });
});

describe('sendEmail', () => {
    it('reporta fallo cuando Resend responde { error } (el SDK no lanza)', async () => {
        mocks.send.mockResolvedValueOnce({ data: null, error: { name: 'validation_error', message: 'dominio no verificado' } });

        const r = await email.sendEmail({ to: 'a@test.com', subject: 'x', html: '<p>x</p>', category: 't' });

        expect(r.success).toBe(false);
        expect(r.error.message).toMatch(/dominio/);
    });

    it('no envía a un destinatario en la lista de supresión', async () => {
        mocks.query.mockResolvedValueOnce({ rows: [{ 1: 1 }] });

        const r = await email.sendEmail({ to: 'rebote@test.com', subject: 'x', html: '<p>x</p>' });

        expect(r).toMatchObject({ success: false, skipped: true });
        expect(mocks.send).not.toHaveBeenCalled();
    });

    it('incluye texto plano, etiqueta de categoría e idempotencia', async () => {
        await email.sendEmail({ to: 'a@test.com', subject: 'x', html: '<p>Hola <a href="https://d.co">aquí</a></p>', category: 'demo', idempotencyKey: 'k1' });

        const [payload, options] = mocks.send.mock.calls[0];
        expect(payload.text).toContain('aquí (https://d.co)');
        expect(payload.tags).toEqual([{ name: 'category', value: 'demo' }]);
        expect(options).toEqual({ idempotencyKey: 'k1' });
    });
});

describe('plantillas', () => {
    it('escapa el HTML que viene del formulario de contacto', async () => {
        await email.sendContactFormEmail({
            name: '<script>alert(1)</script>',
            email: 'x@test.com',
            subject: 'Hola',
            message: '<img src=x onerror=alert(1)>',
        });

        const { html } = mocks.send.mock.calls[0][0];
        expect(html).not.toContain('<script>alert(1)</script>');
        expect(html).not.toContain('<img src=x');
        expect(html).toContain('&lt;script&gt;');
    });

    it('la confirmación de pedido usa la referencia como clave de idempotencia', async () => {
        await email.sendOrderConfirmationEmail('c@test.com', 'Carla Gómez', {
            orderId: 'DY-123', date: '2026-10-01', items: [{ name: 'Café', quantity: 2, price: 30000 }],
            subtotal: 60000, shipping: 0, total: 60000, shippingAddress: 'Calle 1, Bogotá',
        });

        const [payload, options] = mocks.send.mock.calls[0];
        expect(options.idempotencyKey).toBe('order-confirmation/DY-123');
        expect(payload.subject).toContain('DY-123');
        expect(payload.html).toContain('Hola Carla,');
    });

    it('la confirmación de un pedido del sitio en inglés sale en inglés y lleva al sitio en inglés', async () => {
        await email.sendOrderConfirmationEmail('c@test.com', 'Carla Gómez', {
            orderId: 'DY-123', date: '2026-10-01', items: [{ name: 'Café', quantity: 2, price: 30000 }],
            subtotal: 60000, shipping: 0, total: 60000, shippingAddress: 'Calle 1, Bogotá', lang: 'en',
        });

        const [payload, options] = mocks.send.mock.calls[0];
        expect(options.idempotencyKey).toBe('order-confirmation/DY-123');
        expect(payload.subject).toBe('Order DY-123 confirmed');
        expect(payload.html).toContain('<html lang="en">');
        expect(payload.html).toContain('Hi Carla,');
        expect(payload.html).toContain('https://en.dobleyo.cafe/confirmation?ref=DY-123');
        expect(payload.html).toContain('$60,000 COP');
        expect(payload.html).toContain('Free');
        expect(payload.html).not.toContain('Gracias');
    });

    it('sin idioma, los correos del pedido siguen en español', async () => {
        await email.sendShippingNotificationEmail('c@test.com', 'Carla', {
            reference: 'DY-1-ABCD', guideNumber: '123', deliveryCompanyName: 'Coordinadora',
        });
        const [payload] = mocks.send.mock.calls[0];
        expect(payload.subject).toBe('Su pedido DY-1-ABCD va en camino');
        expect(payload.html).toContain('<html lang="es">');
        expect(payload.html).toContain('/rastrea-tu-envio?numero=DY-1-ABCD');
    });

    it('el despacho en inglés enlaza al seguimiento en inglés', async () => {
        await email.sendShippingNotificationEmail('c@test.com', 'Carla', {
            reference: 'DY-1-ABCD', guideNumber: '123', deliveryCompanyName: 'Coordinadora', lang: 'en',
        });
        const [payload] = mocks.send.mock.calls[0];
        expect(payload.subject).toBe('Your order DY-1-ABCD is on its way');
        expect(payload.html).toContain('https://en.dobleyo.cafe/track?number=DY-1-ABCD');
        expect(payload.html).toContain('Track my order');
    });

    it('el correo de entregado no manda a "su cuenta" a quien compró como invitado', async () => {
        const data = { reference: 'DY-1-ABCD', guideNumber: '123', deliveryCompanyName: 'Coordinadora', deliveredAt: '2026-12-22 15:00:00' };

        await email.sendOrderDeliveredEmail('c@test.com', 'Carla', { ...data, hasAccount: true });
        expect(mocks.send.mock.calls[0][0].html).toContain('/cuenta#pedidos');

        await email.sendOrderDeliveredEmail('c@test.com', 'Carla', { ...data, hasAccount: false });
        const guest = mocks.send.mock.calls[1][0].html;
        expect(guest).not.toContain('/cuenta');
        expect(guest).toContain('responda este correo y cuéntenos qué le pareció');
    });

    it('el correo de entregado en inglés reconoce la clave del enlace en inglés', async () => {
        const before = process.env.RECEIPT_LINK_SECRET;
        process.env.RECEIPT_LINK_SECRET = 'secreto-de-prueba';
        try {
            await email.sendOrderDeliveredEmail('c@test.com', 'Carla', {
                reference: 'DY-1-ABCD', deliveryCompanyName: 'Coordinadora', deliveredAt: '2026-12-22 15:00:00', lang: 'en',
            });
        } finally {
            if (before === undefined) delete process.env.RECEIPT_LINK_SECRET; else process.env.RECEIPT_LINK_SECRET = before;
        }
        const [payload] = mocks.send.mock.calls[0];
        expect(payload.subject).toBe('Your order DY-1-ABCD was delivered');
        expect(payload.html).toMatch(/en\.dobleyo\.cafe\/track\?number=DY-1-ABCD&amp;key=/);
        expect(payload.html).toContain('Confirm I received it');
        expect(payload.html).toContain('December 22');
    });

    it('el cambio de estado sale en el idioma del pedido y sin reseña para invitados', async () => {
        await email.sendOrderStatusEmail('c@test.com', 'Carla', { reference: 'DY-1-ABCD', status: 'cancelled', total: 50000, lang: 'en' });
        const en = mocks.send.mock.calls[0][0];
        expect(en.subject).toBe('Your order DY-1-ABCD was cancelled');
        expect(en.html).toContain('$50,000 COP');
        expect(en.html).toContain('https://en.dobleyo.cafe/shop');

        await email.sendOrderStatusEmail('c@test.com', 'Carla', { reference: 'DY-1-ABCD', status: 'delivered', hasAccount: false });
        const guest = mocks.send.mock.calls[1][0].html;
        expect(guest).not.toContain('Dejar una reseña');
        expect(guest).toContain('/tienda');
    });

    it('el boletín lleva cabeceras List-Unsubscribe de un clic', async () => {
        await email.sendNewsletterWelcomeEmail('s@test.com', 'tok123');

        const { headers } = mocks.send.mock.calls[0][0];
        expect(headers['List-Unsubscribe']).toContain('/api/emails/newsletter/unsubscribe?token=tok123');
        expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    });

    it('los correos de cuenta en inglés salen en inglés y llevan al sitio en inglés', async () => {
        await email.sendVerificationEmail('a@test.com', 'tok', 'Ana', 'en');
        await email.sendPasswordResetEmail('a@test.com', 'Ana', 'tok', 'en');
        await email.sendPasswordChangedEmail('a@test.com', 'Ana', { lang: 'en' });
        await email.sendWelcomeEmail('a@test.com', 'Ana', 'en');
        const [verify, reset, changed, welcome] = mocks.send.mock.calls.map(([c]) => c);

        expect(verify.subject).toBe('Confirm your email for DobleYo Café');
        expect(verify.html).toContain('https://en.dobleyo.cafe/verify-email?token=tok');
        expect(verify.html).toContain('Hi Ana,');
        expect(verify.html).toContain('<html lang="en">');
        expect(reset.html).toContain('https://en.dobleyo.cafe/reset-password?token=tok');
        expect(reset.html).not.toContain('Si el botón no funciona');
        expect(changed.html).toContain('https://en.dobleyo.cafe/forgot-password');
        expect(welcome.html).toContain('https://en.dobleyo.cafe/shop');
        for (const { html } of [verify, reset, changed, welcome]) {
            expect(html).not.toMatch(/Hola|Gracias|contraseña|correo/);
        }
    });

    it('sin idioma, los correos de cuenta siguen en español y en el sitio en español', async () => {
        await email.sendVerificationEmail('a@test.com', 'tok', 'Ana');
        await email.sendPasswordResetEmail('a@test.com', 'Ana', 'tok');
        const [verify, reset] = mocks.send.mock.calls.map(([c]) => c);
        expect(verify.subject).toBe('Confirme su correo en DobleYo Café');
        expect(verify.html).toContain('https://dobleyo.cafe/verify-email?token=tok');
        expect(reset.html).toContain('https://dobleyo.cafe/restablecer-contrasena?token=tok');
    });

    it('la bienvenida al boletín en inglés lleva la baja en inglés', async () => {
        await email.sendNewsletterWelcomeEmail('s@test.com', 'tok123', 'en');
        const { subject, html } = mocks.send.mock.calls[0][0];
        expect(subject).toBe('Your 10% off at DobleYo Café');
        expect(html).toContain('https://en.dobleyo.cafe/unsubscribe?token=tok123');
        expect(html).toContain('PRIMERA10');

        await email.sendNewsletterWelcomeEmail('s@test.com', 'tok123');
        expect(mocks.send.mock.calls[1][0].html).toContain('https://dobleyo.cafe/desuscribirse?token=tok123');
    });

    it('los correos de la suscripción salen en su idioma', async () => {
        await email.sendSubscriptionChargeFailedEmail('a@test.com', 'Ana', { reference: 'SUB-1', amount: 52000, failedAttempts: 1, suspended: false, lang: 'en' });
        await email.sendSubscriptionCancelledEmail('a@test.com', 'Ana', { reference: 'SUB-1', productName: 'Huila', lang: 'en' });
        await email.sendSubscriptionCancelledEmail('a@test.com', 'Ana', { reference: 'SUB-1' });
        const [failed, cancelled, cancelledEs] = mocks.send.mock.calls.map(([c]) => c);
        expect(failed.subject).toBe("We couldn't charge your subscription");
        expect(failed.html).toContain('$52,000 COP');
        expect(failed.html).toContain('https://en.dobleyo.cafe/account');
        expect(cancelled.html).toContain('https://en.dobleyo.cafe/subscription');
        expect(cancelledEs.subject).toBe('Su suscripción fue cancelada');
    });

    it('ningún correo usa em dash ni voseo', async () => {
        for (const lang of ['es', 'en']) {
            await email.sendVerificationEmail('a@test.com', 't', 'Ana', lang);
            await email.sendPasswordResetEmail('a@test.com', 'Ana', 't', lang);
            await email.sendPasswordChangedEmail('a@test.com', 'Ana', { sessionsRevoked: true, lang });
            await email.sendWelcomeEmail('a@test.com', 'Ana', lang);
            await email.sendNewsletterWelcomeEmail('a@test.com', 't', lang);
            await email.sendSubscriptionChargeFailedEmail('a@test.com', 'Ana', { reference: 'SUB-1', amount: 1000, failedAttempts: 3, suspended: true, lang });
            await email.sendSubscriptionCancelledEmail('a@test.com', 'Ana', { reference: 'SUB-1', productName: 'Huila', lang });
        }
        const order = {
            orderId: 'DY-1', reference: 'DY-1', items: [{ name: 'Café', quantity: 1, price: 1000 }],
            subtotal: 1000, shipping: 0, total: 1000, shippingAddress: 'Calle 1', guideNumber: '9', issue: 'Dirección errada',
        };
        for (const lang of ['es', 'en']) {
            await email.sendOrderConfirmationEmail('a@test.com', 'Ana', { ...order, lang });
            await email.sendShippingNotificationEmail('a@test.com', 'Ana', { ...order, lang });
            await email.sendShippingIssueEmail('a@test.com', 'Ana', { ...order, lang });
            await email.sendOrderDeliveredEmail('a@test.com', 'Ana', { ...order, lang, hasAccount: false });
            for (const status of ['delivered', 'cancelled', 'refunded']) {
                await email.sendOrderStatusEmail('a@test.com', 'Ana', { ...order, status, lang });
            }
        }
        for (const [{ html, subject }] of mocks.send.mock.calls) {
            expect(html + subject).not.toMatch(/—/);
            expect(html).not.toMatch(/\b(ingresá|hacé|probá|tenés|querés)\b/i);
        }
    });
});

describe('sendNewsletterCampaign', () => {
    it('envía en lotes de 100 y omite los suprimidos', async () => {
        vi.useFakeTimers();
        const subs = Array.from({ length: 150 }, (_, i) => ({ email: `u${i}@test.com`, unsubscribe_token: `t${i}` }));
        mocks.query.mockResolvedValueOnce({ rows: [{ email: 'u0@test.com' }] }); // supresiones

        const promise = email.sendNewsletterCampaign({ subject: 'S', heading: 'H', body: 'Párrafo uno.\n\nDos.' }, subs, 42);
        await vi.runAllTimersAsync();
        const r = await promise;
        vi.useRealTimers();

        expect(r).toMatchObject({ sent: 149, failed: 0, skipped: 1 });
        expect(mocks.batchSend).toHaveBeenCalledTimes(2);
        expect(mocks.batchSend.mock.calls[0][0]).toHaveLength(100);
        expect(mocks.batchSend.mock.calls[0][1]).toEqual({ idempotencyKey: 'campaign/42/0' });
        // Cada destinatario lleva su propio enlace de baja.
        expect(mocks.batchSend.mock.calls[0][0][0].html).toContain('token=t1');
    });
});
