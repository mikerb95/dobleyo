// Reglas puras del seguimiento de despachos: fechas, etapas, custodia,
// acciones de recibido y lectura del número que escribe el cliente.
import { describe, it, expect } from 'vitest';
import {
    toIsoDate,
    sortEventsDesc,
    deliveryIssue,
    journeyStage,
    journeyStep,
    isFinalStage,
    custodyOf,
    receiptActions,
    parseTrackingQuery,
    RECEIPT_REPORT_WINDOW_DAYS,
} from '../shipmentJourney.js';

describe('toIsoDate', () => {
    it('lee la hora de SQLite como UTC cuando se pide', () => {
        expect(toIsoDate('2026-12-20 15:30:00', { assumeUtc: true })).toBe('2026-12-20T15:30:00.000Z');
    });

    it('asume hora de Colombia para fechas de transportadora sin zona', () => {
        expect(toIsoDate('2026-12-20 10:30')).toBe('2026-12-20T15:30:00.000Z');
        expect(toIsoDate('20/12/2026 10:30')).toBe('2026-12-20T15:30:00.000Z');
    });

    it('entiende el formato /Date(ms)/ y fechas ISO con zona', () => {
        expect(toIsoDate('/Date(1766244600000)/')).toBe(new Date(1766244600000).toISOString());
        expect(toIsoDate('2026-12-20T10:30:00-05:00')).toBe('2026-12-20T15:30:00.000Z');
    });

    it('devuelve null con vacío o basura', () => {
        expect(toIsoDate(null)).toBeNull();
        expect(toIsoDate('')).toBeNull();
        expect(toIsoDate('mañana')).toBeNull();
    });
});

describe('sortEventsDesc', () => {
    it('ordena por la fecha interpretada, no por el texto', () => {
        const events = [
            { update_state: 'A', event_date: '09/12/2026 08:00' },
            { update_state: 'B', event_date: '2026-12-10 07:00' },
            { update_state: 'C', event_date: null, created_at: '2026-12-11 12:00:00' },
        ];
        expect(sortEventsDesc(events).map((e) => e.update_state)).toEqual(['C', 'B', 'A']);
    });
});

describe('journeyStage', () => {
    it('sin envío: pago pendiente o preparación según el pedido', () => {
        expect(journeyStage({ shipmentStatus: null, orderStatus: 'pending_payment' })).toBe('pending_payment');
        expect(journeyStage({ shipmentStatus: null, orderStatus: 'paid' })).toBe('preparing');
        expect(journeyStage({ shipmentStatus: null, orderStatus: 'cancelled' })).toBe('cancelled');
    });

    it('guía creada y en camino', () => {
        expect(journeyStage({ shipmentStatus: 'created', orderStatus: 'processing' })).toBe('label_created');
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'shipped' })).toBe('in_transit');
    });

    it('reconoce el reparto y la oficina por el título del último evento', () => {
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'shipped', lastEvent: { update_state: 'En reparto' } })).toBe('out_for_delivery');
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'shipped', lastEvent: { update_state: 'Out for delivery' } })).toBe('out_for_delivery');
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'shipped', lastEvent: { update_state: 'Disponible para recoger en oficina' } })).toBe('at_office');
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'shipped', lastEvent: { update_state: 'En centro de distribución' } })).toBe('in_transit');
    });

    it('el recibido confirmado cuenta como entregado aunque la transportadora no lo reporte', () => {
        expect(journeyStage({ shipmentStatus: 'in_transit', orderStatus: 'delivered', receiptStatus: 'confirmed' })).toBe('delivered');
    });

    it('envío anulado con el pedido vivo vuelve a preparación', () => {
        expect(journeyStage({ shipmentStatus: 'cancelled', orderStatus: 'paid' })).toBe('preparing');
        expect(journeyStage({ shipmentStatus: 'returned', orderStatus: 'shipped' })).toBe('returned');
    });
});

describe('journeyStep e isFinalStage', () => {
    it('la oficina ocupa el lugar del reparto', () => {
        expect(journeyStep('at_office')).toBe(journeyStep('out_for_delivery'));
        expect(journeyStep('delivered')).toBe(4);
        expect(journeyStep('returned')).toBe(-1);
    });

    it('entregado, devuelto y cancelado son finales', () => {
        expect(isFinalStage('delivered')).toBe(true);
        expect(isFinalStage('returned')).toBe(true);
        expect(isFinalStage('cancelled')).toBe(true);
        expect(isFinalStage('in_transit')).toBe(false);
    });
});

describe('custodyOf', () => {
    it('sigue al paquete de la bodega al cliente', () => {
        expect(custodyOf({ shipmentStatus: null, orderStatus: 'paid' })).toBe('dobleyo');
        expect(custodyOf({ shipmentStatus: 'created', orderStatus: 'processing' })).toBe('dobleyo');
        expect(custodyOf({ shipmentStatus: 'in_transit', orderStatus: 'shipped' })).toBe('carrier');
        expect(custodyOf({ shipmentStatus: 'delivered', orderStatus: 'delivered' })).toBe('customer');
        expect(custodyOf({ shipmentStatus: 'returned', orderStatus: 'shipped' })).toBe('returned');
    });

    it('confirmado por el cliente: lo tiene el cliente; reportado como no recibido: en revisión', () => {
        expect(custodyOf({ shipmentStatus: 'in_transit', orderStatus: 'delivered', receiptStatus: 'confirmed' })).toBe('customer');
        expect(custodyOf({ shipmentStatus: 'delivered', orderStatus: 'delivered', receiptStatus: 'not_received' })).toBe('review');
    });

    it('pedido sin pagar o cancelado: nadie lo tiene', () => {
        expect(custodyOf({ shipmentStatus: null, orderStatus: 'pending_payment' })).toBeNull();
        expect(custodyOf({ shipmentStatus: null, orderStatus: 'cancelled' })).toBeNull();
    });
});

describe('receiptActions', () => {
    const now = Date.parse('2026-12-22T12:00:00Z');

    it('en camino: puede confirmar pero no reportar', () => {
        expect(receiptActions({ shipmentStatus: 'in_transit', orderStatus: 'shipped', now })).toEqual({ canConfirm: true, canReport: false });
    });

    it('entregado sin respuesta y dentro de la ventana: ambas', () => {
        expect(receiptActions({ shipmentStatus: 'delivered', orderStatus: 'delivered', deliveredAt: '2026-12-20 15:00:00', now }))
            .toEqual({ canConfirm: true, canReport: true });
    });

    it(`pasados ${RECEIPT_REPORT_WINDOW_DAYS} días ya no se puede reportar, pero sí confirmar`, () => {
        expect(receiptActions({ shipmentStatus: 'delivered', orderStatus: 'delivered', deliveredAt: '2026-10-01 15:00:00', now }))
            .toEqual({ canConfirm: true, canReport: false });
    });

    it('reportado como no recibido: puede confirmar después, no volver a reportar', () => {
        expect(receiptActions({ shipmentStatus: 'delivered', receiptStatus: 'not_received', orderStatus: 'delivered', now }))
            .toEqual({ canConfirm: true, canReport: false });
    });

    it('confirmado, cancelado o sin salir: nada', () => {
        expect(receiptActions({ shipmentStatus: 'delivered', receiptStatus: 'confirmed', orderStatus: 'delivered', now }))
            .toEqual({ canConfirm: false, canReport: false });
        expect(receiptActions({ shipmentStatus: 'delivered', orderStatus: 'refunded', now }))
            .toEqual({ canConfirm: false, canReport: false });
        expect(receiptActions({ shipmentStatus: 'created', orderStatus: 'processing', now }))
            .toEqual({ canConfirm: false, canReport: false });
    });
});

describe('parseTrackingQuery', () => {
    it('reconoce la referencia del pedido aunque venga en minúsculas o con espacios', () => {
        expect(parseTrackingQuery(' dy-1734567890123-ab12cd34ef ')).toEqual({ kind: 'reference', code: 'DY-1734567890123-AB12CD34EF' });
    });

    it('reconoce las referencias antiguas (4 hex) y las de cobros de suscripción', () => {
        expect(parseTrackingQuery('DY-1734567890123-AB12')).toEqual({ kind: 'reference', code: 'DY-1734567890123-AB12' });
        expect(parseTrackingQuery('subc-mjc4x8k0-a1b2c3')).toEqual({ kind: 'reference', code: 'SUBC-MJC4X8K0-A1B2C3' });
    });

    it('trata lo demás como número de guía', () => {
        expect(parseTrackingQuery('2400 4123 4567')).toEqual({ kind: 'guide', code: '240041234567' });
        expect(parseTrackingQuery('mp-98765')).toEqual({ kind: 'guide', code: 'MP-98765' });
    });

    it('rechaza lo que no puede ser ninguno de los dos', () => {
        expect(parseTrackingQuery('')).toBeNull();
        expect(parseTrackingQuery('12')).toBeNull();
        expect(parseTrackingQuery('<script>')).toBeNull();
        expect(parseTrackingQuery('A'.repeat(41))).toBeNull();
    });
});

describe('deliveryIssue', () => {
    it('una novedad que el cliente puede resolver se marca como accionable', () => {
        const issue = deliveryIssue({ update_state: 'Novedad', description: 'Dirección incompleta' }, 'in_transit');
        expect(issue).toMatchObject({ actionable: true });
    });

    it('pérdida o devolución la gestiona el equipo', () => {
        const issue = deliveryIssue({ update_state: 'Novedad', description: 'Paquete en devolución al remitente' }, 'in_transit');
        expect(issue).toMatchObject({ actionable: false });
    });

    it('sin novedad o con el envío cerrado: nada', () => {
        expect(deliveryIssue({ update_state: 'En centro de distribución' }, 'in_transit')).toBeNull();
        expect(deliveryIssue({ update_state: 'Novedad', description: 'Dirección incompleta' }, 'delivered')).toBeNull();
        expect(deliveryIssue(null, 'in_transit')).toBeNull();
    });
});
