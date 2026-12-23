// Pedidos hechos como invitado y la cuenta del cliente.
//
// Un pedido queda a nombre de un usuario (customer_orders.user_id) solo si había
// sesión al pagar. Quien compra sin iniciar sesión, o con la sesión vencida, y
// después entra con una cuenta del mismo correo no veía esa compra en Mi cuenta,
// ni podía confirmar el recibido desde allí. claimGuestOrders() pasa esos
// pedidos a su cuenta.
//
// Reglas:
// - Solo cuentas con el correo verificado (`users.is_verified = 1`; Google y
//   Apple crean cuentas verificadas). Una cuenta antigua sin verificar pudo
//   registrarse con un correo ajeno y vería pedidos de otra persona.
// - Solo pedidos que llegaron a confirmarse. Un pago abandonado de invitado no
//   se trae a la cuenta; uno pendiente se trae cuando se pague.
// - El correo se compara sin distinguir mayúsculas: el pedido guarda el correo
//   como se escribió en el checkout.
import { query } from '../db.js';
import { logger } from '../logger.js';
import { logSystemAudit } from './audit.js';

/** Estados de un pedido de invitado que pasan a la cuenta del cliente. */
export const CLAIMABLE_ORDER_STATUSES = ['paid', 'processing', 'shipped', 'delivered', 'refunded'];

/** Tope de pedidos que se asocian en una pasada (los siguientes, en la próxima). */
const CLAIM_LIMIT = 100;

/**
 * Expresión SQL: ¿el cliente del pedido tiene cuenta? Sirve para no invitar a
 * "su cuenta" a quien compró como invitado y no tiene una.
 * @param {string} alias Alias de customer_orders en la consulta.
 */
export function hasAccountSql(alias = 'o') {
    return `(${alias}.user_id IS NOT NULL OR EXISTS (
        SELECT 1 FROM users u WHERE u.email = ${alias}.customer_email COLLATE NOCASE))`;
}

/**
 * Pasa a la cuenta del usuario los pedidos confirmados que hizo como invitado
 * con su mismo correo. Idempotente; nunca lanza (Mi cuenta sale igual si falla).
 * @param {number} userId
 * @returns {Promise<number>} Cuántos pedidos quedaron asociados en esta llamada.
 */
export async function claimGuestOrders(userId) {
    if (!userId) return 0;
    try {
        const ph = CLAIMABLE_ORDER_STATUSES.map(() => '?').join(', ');
        // Primero una lectura: casi siempre no hay nada que asociar y así no se
        // escribe en la base en cada visita a Mi cuenta.
        const found = await query(
            `SELECT o.id FROM customer_orders o
             JOIN users u ON u.id = ?
             WHERE o.user_id IS NULL AND u.is_verified = 1 AND u.email IS NOT NULL
               AND o.customer_email = u.email COLLATE NOCASE
               AND o.status IN (${ph})
             LIMIT ${CLAIM_LIMIT}`,
            [userId, ...CLAIMABLE_ORDER_STATUSES]
        );
        const ids = found.rows.map((r) => r.id);
        if (!ids.length) return 0;

        const claimed = await query(
            `UPDATE customer_orders SET user_id = ?
             WHERE id IN (${ids.map(() => '?').join(', ')}) AND user_id IS NULL
             RETURNING id, reference`,
            [userId, ...ids]
        );
        const references = claimed.rows.map((r) => r.reference);
        if (references.length) {
            logSystemAudit('claim_guest_orders', 'users', userId, { references }).catch(() => {});
        }
        return references.length;
    } catch (err) {
        logger.error({ err, userId }, '[Pedidos] No se pudieron asociar los pedidos de invitado a la cuenta');
        return 0;
    }
}
