// Pedidos hechos como invitado: pasan a la cuenta verificada del mismo correo.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../db.js', () => ({ query: vi.fn() }));
vi.mock('../audit.js', () => ({ logSystemAudit: vi.fn().mockResolvedValue(null) }));

import { query } from '../../db.js';
import { logSystemAudit } from '../audit.js';
import { claimGuestOrders, hasAccountSql, CLAIMABLE_ORDER_STATUSES } from '../guestOrders.js';

const writes = () => query.mock.calls.filter(([sql]) => /UPDATE customer_orders/.test(sql));

beforeEach(() => {
    vi.clearAllMocks();
});

describe('claimGuestOrders', () => {
    it('sin pedidos que asociar solo lee: no escribe en cada visita a Mi cuenta', async () => {
        query.mockResolvedValueOnce({ rows: [] });
        expect(await claimGuestOrders(7)).toBe(0);
        expect(writes()).toHaveLength(0);
    });

    it('busca por el correo de una cuenta verificada, sin distinguir mayúsculas, solo pedidos confirmados', async () => {
        query.mockResolvedValueOnce({ rows: [] });
        await claimGuestOrders(7);
        const [sql, params] = query.mock.calls[0];
        expect(sql).toMatch(/o\.user_id IS NULL/);
        expect(sql).toMatch(/u\.is_verified = 1/);
        expect(sql).toMatch(/COLLATE NOCASE/);
        expect(params).toEqual([7, ...CLAIMABLE_ORDER_STATUSES]);
        expect(CLAIMABLE_ORDER_STATUSES).not.toContain('pending_payment');
        expect(CLAIMABLE_ORDER_STATUSES).not.toContain('cancelled');
    });

    it('asocia los pedidos encontrados sin quitárselos a otra cuenta y lo deja en la auditoría', async () => {
        query
            .mockResolvedValueOnce({ rows: [{ id: 3 }, { id: 5 }] })
            .mockResolvedValueOnce({ rows: [{ id: 3, reference: 'DY-1-AAAA' }, { id: 5, reference: 'DY-2-BBBB' }] });
        expect(await claimGuestOrders(7)).toBe(2);
        const [sql, params] = writes()[0];
        expect(sql).toMatch(/SET user_id = \?/);
        expect(sql).toMatch(/AND user_id IS NULL/);
        expect(params).toEqual([7, 3, 5]);
        expect(logSystemAudit).toHaveBeenCalledWith('claim_guest_orders', 'users', 7, { references: ['DY-1-AAAA', 'DY-2-BBBB'] });
    });

    it('sin usuario no consulta nada', async () => {
        expect(await claimGuestOrders(null)).toBe(0);
        expect(query).not.toHaveBeenCalled();
    });

    it('nunca lanza: si la base falla, Mi cuenta sale igual', async () => {
        query.mockRejectedValueOnce(new Error('BD caída'));
        expect(await claimGuestOrders(7)).toBe(0);
    });
});

describe('hasAccountSql', () => {
    it('cuenta como cliente con cuenta al dueño del pedido o a una cuenta con su correo', () => {
        const sql = hasAccountSql('o');
        expect(sql).toMatch(/o\.user_id IS NOT NULL/);
        expect(sql).toMatch(/u\.email = o\.customer_email COLLATE NOCASE/);
    });
});
