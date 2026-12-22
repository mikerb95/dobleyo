// API pública de "Rastrea tu envío" (/rastrea-tu-envio y /en/track) y del
// recibido del cliente (Mi cuenta y enlace del correo de entregado).
//
// GET  /api/tracking/:code    guía o referencia DY-... Sin datos personales.
//                             Cabecera opcional X-Receipt-Key: clave del correo.
// POST /api/tracking/receipt  { reference, received, note?, key? }
//                             Con la clave del correo o con sesión del dueño.
import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import rateLimit from 'express-rate-limit';
import { logger } from '../logger.js';
import { optionalAuth } from '../auth.js';
import { lookupTracking, recordReceipt, ReceiptError } from '../services/shipmentTracking.js';
import { verifyReceiptToken } from '../utils/trackingLink.js';
import { isOrderReference } from '../utils/shipmentJourney.js';
import { refreshShipment } from './shipping.js';

export const trackingRouter = Router();

// La página consulta cada minuto mientras está abierta: 90 en 15 minutos deja
// margen para varias pestañas y búsquedas, y frena a quien recorra guías.
// Sin keyGenerator propio: el de la librería usa ipKeyGenerator(req.ip). Pasar
// ipKeyGenerator directo le entrega la petición entera y el límite no se aplica.
const lookupLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 90,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, code: 'rate_limited', error: 'Demasiadas consultas. Intente de nuevo en unos minutos.' },
});

const receiptLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, code: 'rate_limited', error: 'Demasiados intentos. Intente de nuevo en unos minutos.' },
});

const LOOKUP_ERRORS = {
    invalid: 'Escriba un número de guía o de pedido válido.',
    not_found: 'No encontramos un envío con ese número.',
};

trackingRouter.get('/:code', lookupLimiter, optionalAuth, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
        const key = req.get('x-receipt-key') || undefined;
        const result = await lookupTracking(req.params.code, {
            refresh: refreshShipment,
            key,
            userId: req.user?.id ?? null,
        });
        if (result.status !== 200) {
            return res.status(result.status).json({ success: false, code: result.code, error: LOOKUP_ERRORS[result.code] });
        }
        return res.json({ success: true, data: result.data });
    } catch (err) {
        logger.error({ err }, '[GET /api/tracking/:code] Error:');
        return res.status(500).json({ success: false, error: 'Error al consultar el envío' });
    }
});

trackingRouter.post('/receipt',
    receiptLimiter,
    optionalAuth,
    [
        body('reference').isString().trim().toUpperCase().custom(isOrderReference).withMessage('Referencia inválida'),
        body('received').isBoolean().withMessage('Respuesta inválida').toBoolean(),
        body('note').optional({ values: 'falsy' }).isString().isLength({ max: 500 }).withMessage('El comentario es muy largo'),
        body('key').optional({ values: 'falsy' }).isString().isLength({ max: 64 }),
    ],
    async (req, res) => {
        const errors = validationResult(req);
        if (!errors.isEmpty()) return res.status(422).json({ success: false, errors: errors.array() });

        const { reference, received, note, key } = req.body;
        let source;
        let ownerId = null;
        if (key && verifyReceiptToken(reference, key)) {
            source = 'email';
        } else if (req.user?.id) {
            // El id 0 es el usuario de desarrollo: no tiene pedidos.
            source = 'account';
            ownerId = req.user.id;
        } else {
            return res.status(401).json({ success: false, code: 'unauthorized', error: 'Inicie sesión o use el enlace del correo para responder.' });
        }

        try {
            const data = await recordReceipt({
                reference,
                received,
                note,
                source,
                ownerId,
                actorUserId: req.user?.id || null,
            });
            return res.json({ success: true, data });
        } catch (err) {
            if (err instanceof ReceiptError) {
                return res.status(err.status).json({ success: false, code: err.code, error: err.message });
            }
            logger.error({ err }, '[POST /api/tracking/receipt] Error:');
            return res.status(500).json({ success: false, error: 'Error al registrar la respuesta' });
        }
    }
);
