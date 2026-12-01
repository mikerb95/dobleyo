import express from 'express';
import { logger } from '../logger.js';
import { authenticateToken, requireRole } from '../auth.js';
import { apiLimiter } from '../middleware/rateLimit.js';
import { idempotency } from '../middleware/idempotency.js';
import { assertFarmOwnership, assertLotAccess, filterRowsByLotAccess } from '../middleware/farmAuth.js';
import { logAudit } from '../services/audit.js';
import { sendNtfyAsync } from '../services/ntfy.js';
import {
  createHarvest, storeGreenCoffee, sendToRoasting, receiveRoasted,
  storeRoasted, getRoastedStorageDetail, createPackaging,
  getHarvests, getGreenInventory, getRoastingBatches, getRoastedCoffee,
  getRoastedForStorage, getPackaged, getPackagingStats, getLotStage, getAllLots,
  deleteHarvest, deleteRoastedStorage, deleteRoastedCoffee, deleteRoastingBatch,
  getRoastedForCupping, getCuppings, createCupping, registerOpeningStock, listOpeningProducts, ensureFarm,
} from '../services/coffeeService.js';
import { getWorkQueue, getLotJourney } from '../services/workflowService.js';

export const coffeeRouter = express.Router();

// Ojo: varias rutas destructuran `process` de req.body (el proceso del café),
// lo que sombrea el global de Node. La base del sitio se resuelve aquí arriba.
const SITE_URL = process.env.SITE_BASE_URL || 'https://dobleyo.cafe';

coffeeRouter.use(apiLimiter);
coffeeRouter.use(authenticateToken);
coffeeRouter.use(requireRole(['admin', 'caficultor']));
// Idempotencia de la cola offline móvil: los POST con client_op_id
// no se re-ejecutan al reintentarse (devuelven la respuesta guardada).
coffeeRouter.use(idempotency);

/**
 * Costo del paso, solo si quien registra es admin.
 *
 * El caficultor usa los mismos formularios (y la app móvil) pero no ve ni digita
 * montos: si envía un costo, se descarta en silencio en vez de rechazar el
 * registro completo — el paso de producción es lo que importa.
 */
function costFrom(req) {
  if (req.user?.role !== 'admin') return undefined;
  const { cost } = req.body;
  if (!cost || typeof cost !== 'object') return undefined;
  return cost;
}

/** Insumos de empaque: mismo criterio de rol que los costos. */
function suppliesFrom(req) {
  if (req.user?.role !== 'admin') return {};
  const { bagSupplyId, labelSupplyId } = req.body;
  return { bagSupplyId: bagSupplyId || null, labelSupplyId: labelSupplyId || null };
}

// Helper: envía la respuesta de error de negocio o 500
function handleErr(res, err, context) {
  if (err.status) return res.status(err.status).json({ success: false, error: err.message, ...(err.detail && { detail: err.detail }) });
  logger.error({ err }, context);
  res.status(500).json({ success: false, error: 'Error interno del servidor' });
}

// 1. Cosecha
coffeeRouter.post('/harvest', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  try {
    const { farm, region, altitude, variety, climate, process, aroma, tasteNotes, recordedAt,
            harvestWeightKg } = req.body;
    try {
      await assertFarmOwnership(farm, req.user);
    } catch (authErr) {
      return res.status(authErr.status ?? 403).json({ success: false, error: authErr.message });
    }
    const data = await createHarvest({
      farm, region, altitude, variety, climate, process, aroma, tasteNotes, recordedAt,
      // Datos de compra: solo admin. El caficultor registra la cosecha sin montos.
      ...(req.user?.role === 'admin' ? { harvestWeightKg } : {}),
      cost: costFrom(req), user: req.user,
    });

    // Finca escrita a mano por el admin: queda en el maestro para la próxima vez.
    if (req.user?.role === 'admin' && req.body.farmName) {
      await ensureFarm({ slug: farm, name: req.body.farmName, region, altitude, user: req.user })
        .catch((err) => logger.error({ err, farm }, 'No se pudo agregar la finca al maestro'));
    }

    // Recogida la cosecha, el lote queda pendiente de ingreso al inventario de
    // café verde: se avisa por ntfy sin bloquear la respuesta.
    sendNtfyAsync({
      title:    'Ingreso pendiente en inventario',
      message:  `Lote ${data.lotId} (${farm} · ${variety}) fue registrado en cosecha y está pendiente de ingreso al inventario de café verde.`,
      priority: 3,
      tags:     ['seedling'],
      click:    `${SITE_URL}/admin/produccion?lote=${encodeURIComponent(data.lotId)}`,
    });

    res.status(201).json({ success: true, message: 'Lote registrado correctamente', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en harvest');
  }
});

// 2. Almacenamiento verde
coffeeRouter.post('/inventory-storage', async (req, res) => {
  try {
    const { lotId, weight, weightUnit, location, storageDate, notes, recordedAt } = req.body;
    await assertLotAccess('lot', lotId, req.user);
    const data = await storeGreenCoffee({ lotId, weight, weightUnit, location, storageDate, notes, recordedAt, cost: costFrom(req), user: req.user });
    res.status(201).json({ success: true, message: 'Café verde almacenado correctamente', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en inventory-storage');
  }
});

// 3. Enviar a tostión
coffeeRouter.post('/send-roasting', async (req, res) => {
  try {
    const { lotId, quantitySent, targetTemp, notes, recordedAt } = req.body;
    await assertLotAccess('lot', lotId, req.user);
    const data = await sendToRoasting({ lotId, quantitySent, targetTemp, notes, recordedAt, cost: costFrom(req), user: req.user });
    res.status(201).json({ success: true, message: 'Lote enviado a tostión correctamente', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en send-roasting');
  }
});

// 4. Recoger del tueste
coffeeRouter.post('/roast-retrieval', async (req, res) => {
  try {
    const { roastingId, roastLevel, roastedWeight, actualTemp, roastTime, observations, recordedAt } = req.body;
    await assertLotAccess('roastingBatch', roastingId, req.user);
    const data = await receiveRoasted({ roastingId, roastLevel, roastedWeight, actualTemp, roastTime, observations, recordedAt, cost: costFrom(req), user: req.user });
    res.status(201).json({ success: true, message: 'Café tostado registrado correctamente', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en roast-retrieval');
  }
});

// 5. Almacenar tostado
coffeeRouter.post('/roasted-storage', async (req, res) => {
  try {
    const { roastedId, location, container, containerCount, conditions, notes, recordedAt } = req.body;
    await assertLotAccess('roasted', roastedId, req.user);
    const data = await storeRoasted({ roastedId, location, container, containerCount, conditions, notes, recordedAt, cost: costFrom(req), user: req.user });
    res.status(201).json({ success: true, message: 'Café tostado almacenado correctamente', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en roasted-storage');
  }
});

// 5.1 Detalle de almacenamiento
coffeeRouter.get('/roasted-storage/:id', async (req, res) => {
  try {
    await assertLotAccess('roastedStorage', req.params.id, req.user);
    const data = await getRoastedStorageDetail(req.params.id);
    res.json(data);
  } catch (err) {
    handleErr(res, err, 'Error obteniendo detalle de almacenamiento');
  }
});

// 6. Empaque
coffeeRouter.post('/packaging', async (req, res) => {
  try {
    const { roastedStorageId, acidity, body, balance, presentation, grindSize, packageSize, unitCount, notes, addToInventory, recordedAt } = req.body;
    await assertLotAccess('roastedStorage', roastedStorageId, req.user);
    const data = await createPackaging({
      roastedStorageId, acidity, body, balance, presentation, grindSize, packageSize,
      unitCount, notes, addToInventory, recordedAt, ...suppliesFrom(req), user: req.user,
    });

    await logAudit(req.user.id, 'create', 'packaged_coffee', data.packagedId, {
      roasted_storage_id: roastedStorageId, lot_id: data.lotId,
      presentation, grind_size: grindSize || null, package_size: packageSize,
      unit_count: unitCount, consumed_kg: data.consumedKg, remaining_kg: data.remainingKg,
      lot_exhausted: data.lotExhausted, product_id: data.productId,
      packaging_cost_cop: data.packagingCostCop,
    });

    res.status(201).json({
      success: true,
      ...data,
      message: data.inventoryMovementCreated
        ? `Café preparado para venta y ${unitCount} unidades agregadas al inventario`
        : 'Café preparado para venta correctamente',
    });
  } catch (err) {
    handleErr(res, err, 'Error en packaging');
  }
});

// 7.1 Productos de café de la tienda, para sumarles las bolsas del inventario inicial.
coffeeRouter.get('/opening-stock/products', requireRole('admin'), async (_req, res) => {
  try {
    res.json({ success: true, data: await listOpeningProducts() });
  } catch (err) {
    handleErr(res, err, 'Error en GET opening-stock/products');
  }
});

// 7. Inventario inicial: café que ya estaba en bodega antes del sistema.
// Solo admin: crea el lote directamente en su etapa actual.
coffeeRouter.post('/opening-stock', requireRole('admin'), async (req, res) => {
  try {
    const b = req.body ?? {};
    const data = await registerOpeningStock({
      stage: b.stage, farm: b.farm, region: b.region, altitude: b.altitude,
      variety: b.variety, process: b.process, climate: b.climate,
      aroma: b.aroma, tasteNotes: b.tasteNotes, harvestDate: b.harvestDate,
      kg: b.kg, location: b.location, storageDate: b.storageDate, notes: b.notes,
      roastLevel: b.roastLevel, roastDate: b.roastDate, greenKg: b.greenKg,
      container: b.container, containerCount: b.containerCount,
      presentation: b.presentation, grindSize: b.grindSize, packageSize: b.packageSize,
      unitCount: b.unitCount, acidity: b.acidity, body: b.body, balance: b.balance,
      productId: b.productId, variantId: b.variantId, prelabeled: b.prelabeled === true,
      valueCop: b.valueCop, farmName: b.farmName,
      user: req.user,
    });

    await logAudit(req.user.id, 'create', 'opening_stock', data.lotId, {
      stage: data.stage, kg: data.kg, location: data.location, farm: b.farm,
      product_id: data.packaged?.productId ?? null, variant_id: data.stock?.variantId ?? null,
      value_cop: data.value ?? null,
    });

    res.status(201).json({ success: true, message: 'Inventario inicial registrado', ...data });
  } catch (err) {
    handleErr(res, err, 'Error en opening-stock');
  }
});

// GETs de lista. El caficultor solo recibe filas de sus lotes (ver farmAuth.js).
const listRoute = (path, load, label) => coffeeRouter.get(path, async (req, res) => {
  try { res.json(await filterRowsByLotAccess(await load(), req.user)); }
  catch (err) { handleErr(res, err, `Error en GET ${label}`); }
});
listRoute('/harvests',            getHarvests,          'harvests');
listRoute('/green-inventory',     getGreenInventory,    'green-inventory');
listRoute('/roasting-batches',    getRoastingBatches,   'roasting-batches');
listRoute('/roasted-coffee',      getRoastedCoffee,     'roasted-coffee');
listRoute('/roasted-for-storage', getRoastedForStorage, 'roasted-for-storage');
listRoute('/packaged',            getPackaged,          'packaged');
listRoute('/roasted-for-cupping', getRoastedForCupping, 'roasted-for-cupping');
listRoute('/cupping',             getCuppings,          'cupping');
// Totales agregados sin detalle por lote: solo admin.
coffeeRouter.get('/packaging-stats', requireRole('admin'), async (_req, res) => { try { res.json({ success: true, data: await getPackagingStats() }); } catch (err) { handleErr(res, err, 'Error en GET packaging-stats'); } });

// Flujo guiado: bandeja de "qué sigue" y ficha del lote.
// Solo lectura; los pasos se siguen registrando en los POST de arriba.
coffeeRouter.get('/workflow/queue', async (req, res) => {
  try {
    res.json({ success: true, data: await getWorkQueue(req.user) });
  } catch (err) {
    handleErr(res, err, '[GET /workflow/queue] Error');
  }
});

coffeeRouter.get('/workflow/lots/:lotId', async (req, res) => {
  try {
    const data = await getLotJourney(req.params.lotId, req.user);
    if (!data) return res.status(404).json({ success: false, error: 'Lote no encontrado' });
    res.json({ success: true, data });
  } catch (err) {
    handleErr(res, err, '[GET /workflow/lots/:lotId] Error');
  }
});

// Stage del lote
coffeeRouter.get('/lots/:lotId/stage', async (req, res) => {
  try {
    const { lotId } = req.params;
    if (!lotId) return res.status(400).json({ success: false, error: 'lotId requerido' });
    await assertLotAccess('lot', lotId, req.user);
    res.json({ success: true, ...(await getLotStage(lotId)) });
  } catch (err) {
    handleErr(res, err, '[GET /lots/:lotId/stage] Error');
  }
});

// Todos los lotes
coffeeRouter.get('/lots', async (req, res) => {
  try {
    const all = await getAllLots();
    if (req.user.role === 'admin') return res.json(all);
    const lots = await filterRowsByLotAccess(all.lots, req.user);
    const count = (status) => lots.filter((l) => l.status === status).length;
    res.json({
      lots,
      total: lots.length,
      breakdown: { verde: count('verde'), en_tostado: count('en_tostado'), tostado: count('tostado'), pendiente: count('pendiente') },
    });
  } catch (err) {
    handleErr(res, err, '[GET /lots] Error general');
  }
});

// DELETEs: solo admin. El caficultor registra pasos pero no borra historia.
coffeeRouter.delete('/harvest/:lotId', requireRole('admin'), async (req, res) => {
  try {
    await deleteHarvest(req.params.lotId);
    res.json({ success: true, message: 'Lote eliminado correctamente' });
  } catch (err) {
    handleErr(res, err, '[DELETE /harvest] Error');
  }
});

coffeeRouter.delete('/roasted-storage/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteRoastedStorage(req.params.id);
    res.json({ success: true, message: 'Café tostado almacenado eliminado correctamente' });
  } catch (err) {
    handleErr(res, err, '[DELETE /roasted-storage] Error');
  }
});

coffeeRouter.delete('/roasted-coffee/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteRoastedCoffee(req.params.id);
    res.json({ success: true, message: 'Café tostado pendiente eliminado correctamente' });
  } catch (err) {
    handleErr(res, err, '[DELETE /roasted-coffee] Error');
  }
});

coffeeRouter.delete('/roasting-batch/:id', requireRole('admin'), async (req, res) => {
  try {
    await deleteRoastingBatch(req.params.id);
    res.json({ success: true, message: 'Lote en proceso de tostado eliminado correctamente' });
  } catch (err) {
    handleErr(res, err, '[DELETE /roasting-batch] Error');
  }
});

// Cupping SCA
coffeeRouter.post('/cupping', async (req, res) => {
  try {
    await assertLotAccess('roasted', req.body?.roastedId, req.user);
    const data = await createCupping({ ...req.body, userId: req.user.id });
    res.status(201).json({ success: true, message: 'Cupping registrado correctamente', ...data });
  } catch (err) {
    handleErr(res, err, '[POST /cupping] Error');
  }
});
