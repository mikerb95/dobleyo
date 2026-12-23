// Material Management (/api/materials): existencias, en proceso, movimientos
// de los tres libros y bajas por pérdida o avería. Solo admin.
// La lógica vive en services/materialService.js; aquí solo hay HTTP y permisos.
// Los traslados de café a granel siguen en POST /api/storage/transfers.
import { Router } from 'express';
import { body, validationResult } from 'express-validator';
import { logger } from '../logger.js';
import { authenticateToken, requireRole } from '../auth.js';
import { apiLimiter } from '../middleware/rateLimit.js';
import { idempotency } from '../middleware/idempotency.js';
import {
  getOverview, listBulkStock, listInProcess, listProductStock, listSupplyStock,
  listMovements, writeOff,
} from '../services/materialService.js';
import { MATERIALS, WRITE_OFF_CODES, WRITE_OFF_NOTE_MAX } from '../utils/materials.js';
import { STOCK_STATES } from '../services/storageService.js';

export const materialsRouter = Router();

materialsRouter.use(apiLimiter);
materialsRouter.use(authenticateToken);
materialsRouter.use(requireRole(['admin']));
materialsRouter.use(idempotency);

function handleErr(res, err, context) {
  if (err.status) {
    return res.status(err.status).json({
      success: false, error: err.message, ...(err.detail && { detail: err.detail }),
    });
  }
  logger.error({ err }, context);
  res.status(500).json({ success: false, error: 'Error interno del servidor' });
}

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

// ── Existencias ──────────────────────────────────────────────────────────────

materialsRouter.get('/overview', async (_req, res) => {
  try { res.json({ success: true, data: await getOverview() }); }
  catch (err) { handleErr(res, err, '[GET /api/materials/overview] Error'); }
});

materialsRouter.get('/stock/bulk', async (req, res) => {
  try {
    const out = await listBulkStock({
      state: str(req.query.state), zoneId: str(req.query.zone), q: str(req.query.q),
    });
    res.json({ success: true, ...out });
  } catch (err) { handleErr(res, err, '[GET /api/materials/stock/bulk] Error'); }
});

materialsRouter.get('/stock/in-process', async (_req, res) => {
  try { res.json({ success: true, data: await listInProcess() }); }
  catch (err) { handleErr(res, err, '[GET /api/materials/stock/in-process] Error'); }
});

materialsRouter.get('/stock/products', async (req, res) => {
  try {
    const out = await listProductStock({
      show: str(req.query.show) || 'all', category: str(req.query.category), q: str(req.query.q),
    });
    res.json({ success: true, ...out });
  } catch (err) { handleErr(res, err, '[GET /api/materials/stock/products] Error'); }
});

materialsRouter.get('/stock/supplies', async (req, res) => {
  try { res.json({ success: true, ...(await listSupplyStock({ q: str(req.query.q) })) }); }
  catch (err) { handleErr(res, err, '[GET /api/materials/stock/supplies] Error'); }
});

// ── Movimientos ──────────────────────────────────────────────────────────────

materialsRouter.get('/movements', async (req, res) => {
  try {
    const out = await listMovements({
      material: str(req.query.material),
      kind: str(req.query.kind),
      from: str(req.query.from),
      to: str(req.query.to),
      q: str(req.query.q),
      limit: req.query.limit,
      offset: req.query.offset,
    });
    res.json({ success: true, ...out });
  } catch (err) { handleErr(res, err, '[GET /api/materials/movements] Error'); }
});

// ── Pérdidas y averías ───────────────────────────────────────────────────────

materialsRouter.post('/write-offs',
  [
    body('material').isIn(MATERIALS).withMessage('Elija qué material se da de baja'),
    body('reason').isIn(WRITE_OFF_CODES).withMessage('Elija el motivo de la baja'),
    body('quantity').isFloat({ gt: 0 }).withMessage('La cantidad debe ser mayor que cero').toFloat(),
    body('notes').optional({ values: 'null' }).isString().isLength({ max: WRITE_OFF_NOTE_MAX })
      .withMessage(`La nota admite hasta ${WRITE_OFF_NOTE_MAX} caracteres`),
    body('locationCode').if(body('material').equals('bulk')).trim().notEmpty().withMessage('Elija la ubicación'),
    body('lotId').if(body('material').equals('bulk')).trim().notEmpty().withMessage('Elija el lote'),
    body('stockState').if(body('material').equals('bulk')).isIn(STOCK_STATES).withMessage('Estado del café inválido'),
    body('productId').if(body('material').equals('product')).trim().notEmpty().withMessage('Elija el producto'),
    body('variantId').optional({ values: 'null' }).isInt({ min: 1 }).withMessage('Presentación inválida').toInt(),
    body('supplyId').if(body('material').equals('supply')).isInt({ min: 1 }).withMessage('Elija el insumo').toInt(),
  ],
  async (req, res) => {
    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(422).json({ success: false, error: errors.array()[0].msg, errors: errors.array() });
    }
    try {
      const data = await writeOff({
        ...req.body,
        movementUid: req.body.movementUid || req.body.client_op_id,
        user: req.user,
      });
      res.status(201).json({ success: true, message: 'Baja registrada', data });
    } catch (err) { handleErr(res, err, '[POST /api/materials/write-offs] Error'); }
  }
);
