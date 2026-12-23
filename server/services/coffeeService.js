/**
 * Servicio de pipeline de café: cosecha → verde → tostión → almacén → empaque → venta.
 * Todas las funciones son puras (sin req/res) — lanzan errores con { status, message } en fallas de negocio.
 */
import crypto from 'crypto';
import { query, withTransaction } from '../db.js';
import { assertCanAdvance, getCurrentStage, STAGE_LABELS } from './lotStateMachine.js';
import { postMovement, issueFromLotFIFO, resolveLocationForIntake } from './storageService.js';
import { resolveRecordedAt, recordedDay } from '../utils/recordDate.js';
import { recordCost, consumeSupply } from './costService.js';
import { logger } from '../logger.js';
import { lotFromCheckNumber, PRELABELED_NOTE } from './workflowService.js';
import { scheduleStockSync } from './mlStock.js';
import { packagedProductFields } from '../utils/lotLabels.js';

// ── Helpers ─────────────────────────────────────────────────────────────────

function bizError(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

const FARM_MAP = {
  'finca-la-sierra': { region: 'HUI', altitude: 1800 },
  'finca-nariño':    { region: 'NAR', altitude: 1900 },
  'finca-cauca':     { region: 'CAU', altitude: 1750 },
};

const PACKAGE_KG = { '100g': 0.1, '250g': 0.25, '500g': 0.5, '1kg': 1.0 };

/**
 * Registra el costo de un paso del pipeline sin poder tumbarlo.
 *
 * Se llama siempre después de que el paso quedó guardado: el costo es un dato
 * administrativo y un error contable no puede dejar al operario sin registrar
 * la cosecha o el empaque. El costo es opcional — sin monto no hace nada.
 *
 * @returns {Promise<{costId: number, accounted: boolean}|null>}
 */
async function trackCost({ cost, lotId, costType, qtyKg, qtyUnits, supplyId, sourceTable, sourceId, recordedAt, user }) {
  const amount = cost?.amount;
  if (amount == null || amount === '' || !lotId) return null;

  try {
    return await recordCost({
      lotId, costType, amount, qtyKg, qtyUnits, supplyId,
      paymentMethod: cost.paymentMethod, partnerId: cost.partnerId, notes: cost.notes,
      sourceTable, sourceId, recordedAt, user,
    });
  } catch (err) {
    logger.error({ err, lotId, costType }, 'No se pudo registrar el costo del paso de producción');
    return null;
  }
}

// ── 1. Cosecha ───────────────────────────────────────────────────────────────

export async function createHarvest({ farm, region, altitude, variety, climate, process, aroma, tasteNotes, recordedAt, harvestWeightKg, cost, user }) {
  // El perfil sensorial (aroma, notas) es opcional en finca: la catación es
  // el momento natural para describirlo. Las columnas son NOT NULL, por eso
  // se guarda vacío en vez de null.
  if (!farm || !variety || !climate || !process) {
    throw bizError(400, 'Faltan campos requeridos');
  }

  // Fecha real de la cosecha: permite digitar el registro días después.
  const createdAt = resolveRecordedAt(recordedAt);

  let farmRegion = region;
  let farmAltitude = altitude;

  if (!farmRegion || !farmAltitude) {
    const info = FARM_MAP[farm];
    if (info) { farmRegion = info.region; farmAltitude = info.altitude; }
  }

  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  const lotId = `COL-${farmRegion}-${farmAltitude}-${variety}-${process}-${suffix}`;

  // Kg recibidos del caficultor. Es el peso de origen, no el que llega a bodega:
  // la diferencia entre ambos es la merma de secado y selección.
  const harvestKg = harvestWeightKg != null && harvestWeightKg !== ''
    ? parseFloat(harvestWeightKg) : null;
  if (harvestKg != null && (!isFinite(harvestKg) || harvestKg <= 0)) {
    throw bizError(400, 'Peso de cosecha inválido');
  }

  // `yield_factor` no se escribe aquí: es columna del módulo de precio FNC, que
  // la crea en su propia migración y la captura con PUT /api/fnc/lot/:lotId/yield-factor.
  // Escribirla desde acá ataría el pipeline al orden de otra migración.
  const result = await query(
    `INSERT INTO coffee_harvests
       (lot_id, farm, region, altitude, variety, climate, process, aroma, taste_notes,
        harvest_weight_kg, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now'))) RETURNING id`,
    [lotId, farm, farmRegion, farmAltitude, variety, climate, process,
     (aroma || '').trim(), (tasteNotes || '').trim(), harvestKg, createdAt]
  );
  const harvestId = result.rows[0].id;

  // Lo pagado al caficultor entra al libro de costos — de ahí lo lee también el
  // comparativo de precio FNC. El monto queda fijo: el costo por kg se calcula
  // después contra los kilos que efectivamente ingresen a bodega.
  const tracked = await trackCost({
    cost, lotId, costType: 'farmer_payment', qtyKg: harvestKg,
    sourceTable: 'coffee_harvests', sourceId: harvestId, recordedAt: createdAt, user,
  });

  return { lotId, harvestId, harvestWeightKg: harvestKg, cost: tracked };
}

// ── 2. Almacenamiento verde ──────────────────────────────────────────────────

export async function storeGreenCoffee({ lotId, weight, weightUnit, location, storageDate, notes, user, movementUid, recordedAt, cost }) {
  if (!lotId || !weight || !location || !storageDate) {
    throw bizError(400, 'Faltan campos requeridos');
  }

  // La fecha de almacenamiento manda: el registro puede digitarse días después
  // y tanto el inventario como el asiento en el ledger quedan con esa fecha.
  const createdAt = resolveRecordedAt(recordedAt || storageDate);
  const storageDay = recordedDay(createdAt) || storageDate;

  await assertCanAdvance(query, lotId, 'in_storage_green');

  const harvest = await query('SELECT id FROM coffee_harvests WHERE lot_id = ?', [lotId]);
  if (!harvest.rows.length) throw bizError(404, 'Lote no encontrado');
  const harvestId = harvest.rows[0].id;

  const weightNum = parseFloat(weight);
  if (!isFinite(weightNum) || weightNum <= 0) throw bizError(400, 'Peso inválido');
  const weightKg = weightUnit === 'lb' ? parseFloat((weightNum * 0.453592).toFixed(3)) : weightNum;

  // La ubicación deja de ser texto libre: se valida contra el maestro (activa,
  // no bloqueada y apta para café verde) antes de escribir nada.
  const loc = await resolveLocationForIntake(location, 'green');

  // El registro de inventario y el asiento en el ledger son una sola operación:
  // no puede existir uno sin el otro.
  const stored = await withTransaction(async (tx) => {
    const result = await tx.query(
      `INSERT INTO green_coffee_inventory (harvest_id, lot_id, weight_kg, location, location_id, storage_date, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now'))) RETURNING id`,
      [harvestId, lotId, weightKg, loc.code, loc.id, storageDay, notes || null, createdAt]
    );
    const storageId = result.rows[0].id;

    await postMovement({
      type: 'receipt', to: loc.id, lotId, stockState: 'green', qtyKg: weightKg,
      sourceTable: 'green_coffee_inventory', sourceId: storageId,
      reasonCode: 'harvest_intake', notes: notes || null,
      movementUid: movementUid || `green-in:${storageId}`, user, performedAt: createdAt,
    }, tx);

    return { storageId, location: loc.code };
  });

  // Transporte de la carga desde la finca hasta la bodega.
  const tracked = await trackCost({
    cost, lotId, costType: 'transport_to_storage', qtyKg: weightKg,
    sourceTable: 'green_coffee_inventory', sourceId: stored.storageId, recordedAt: createdAt, user,
  });

  return { ...stored, cost: tracked };
}

// ── 3. Enviar a tostión ──────────────────────────────────────────────────────

export async function sendToRoasting({ lotId, quantitySent, targetTemp, notes, user, movementUid, recordedAt, cost }) {
  if (!lotId || !quantitySent) throw bizError(400, 'Faltan campos requeridos');

  const createdAt = resolveRecordedAt(recordedAt);

  await assertCanAdvance(query, lotId, 'sent_to_roasting');

  const quantitySentNum = parseFloat(quantitySent);
  if (!isFinite(quantitySentNum) || quantitySentNum <= 0) throw bizError(400, 'Cantidad inválida');

  // La disponibilidad ya no se estima restando tablas: sale de los quants, que
  // son la proyección del ledger. issueFromLotFIFO la valida y retira en la
  // misma transacción, así dos envíos simultáneos no pueden sobregirar el lote.
  const sent = await withTransaction(async (tx) => {
    const result = await tx.query(
      `INSERT INTO roasting_batches (lot_id, quantity_sent_kg, target_temp, notes, status, created_at)
       VALUES (?, ?, ?, ?, 'in_roasting', COALESCE(?, datetime('now'))) RETURNING id`,
      [lotId, quantitySentNum, targetTemp ? parseInt(targetTemp) : null, notes || null, createdAt]
    );
    const roastingId = result.rows[0].id;

    const { issued } = await issueFromLotFIFO(tx, {
      lotId, stockState: 'green', qtyKg: quantitySentNum,
      sourceTable: 'roasting_batches', sourceId: roastingId,
      reasonCode: 'sent_to_roasting', notes: notes || null,
      uidPrefix: movementUid || `roast-out:${roastingId}`, user, performedAt: createdAt,
    });

    return { roastingId, issuedFrom: issued };
  });

  // Transporte de la bodega hacia la empresa tostadora.
  const tracked = await trackCost({
    cost, lotId, costType: 'transport_to_roaster', qtyKg: quantitySentNum,
    sourceTable: 'roasting_batches', sourceId: sent.roastingId, recordedAt: createdAt, user,
  });

  return { ...sent, cost: tracked };
}

// ── 4. Recoger del tueste ────────────────────────────────────────────────────

export async function receiveRoasted({ roastingId, roastLevel, roastedWeight, actualTemp, roastTime, observations, recordedAt, cost, user }) {
  if (!roastingId || !roastLevel || !roastedWeight) throw bizError(400, 'Faltan campos requeridos');

  const createdAt = resolveRecordedAt(recordedAt);

  const roastingResult = await query(
    'SELECT quantity_sent_kg, lot_id FROM roasting_batches WHERE id = ?', [roastingId]
  );
  if (!roastingResult.rows.length) throw bizError(404, 'Lote en tostión no encontrado');

  const { quantity_sent_kg: quantitySent, lot_id: roastLotId } = roastingResult.rows[0];
  const roastedWeightNum = parseFloat(roastedWeight);
  const quantitySentNum  = parseFloat(quantitySent);

  if (!isFinite(roastedWeightNum) || roastedWeightNum <= 0) {
    throw bizError(400, 'Peso tostado inválido: debe ser mayor a 0');
  }
  if (roastedWeightNum >= quantitySentNum) {
    throw bizError(400, 'El peso tostado no puede ser igual o mayor al peso enviado (siempre hay pérdida por evaporación)', {
      sent_kg: quantitySentNum, received_kg: roastedWeightNum,
    });
  }
  const minReasonable = parseFloat((quantitySentNum * 0.60).toFixed(3));
  if (roastedWeightNum < minReasonable) {
    throw bizError(400,
      `Peso tostado inusualmente bajo (${roastedWeightNum} kg). Evaporación máxima esperada ~35%. Mínimo razonable: ${minReasonable} kg`,
      { sent_kg: quantitySentNum, received_kg: roastedWeightNum, min_reasonable_kg: minReasonable }
    );
  }

  if (roastLotId) await assertCanAdvance(query, roastLotId, 'roasted');

  const weightLossPercent = parseFloat(((quantitySentNum - roastedWeightNum) / quantitySentNum * 100).toFixed(2));

  const result = await query(
    `INSERT INTO roasted_coffee (roasting_id, roast_level, weight_kg, weight_loss_percent, actual_temp, roast_time_minutes, observations, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'ready_for_storage', COALESCE(?, datetime('now'))) RETURNING id`,
    [roastingId, roastLevel, roastedWeightNum, weightLossPercent,
     actualTemp ? parseInt(actualTemp) : null, roastTime ? parseInt(roastTime) : null, observations || null,
     createdAt]
  );

  await query('UPDATE roasting_batches SET status = ? WHERE id = ?', ['completed', roastingId]);

  const roastedId = result.rows[0].id;

  // Maquila del tueste. Se imputa sobre los kg que salieron del tostador, no
  // sobre los enviados: el café evaporado no se puede vender, así que su parte
  // del costo la absorbe el café bueno.
  const tracked = await trackCost({
    cost, lotId: roastLotId, costType: 'roasting_service', qtyKg: roastedWeightNum,
    sourceTable: 'roasted_coffee', sourceId: roastedId, recordedAt: createdAt, user,
  });

  return { roastedId, weightLossPercent, cost: tracked };
}

// ── 5. Almacenar tostado ─────────────────────────────────────────────────────

export async function storeRoasted({ roastedId, location, container, containerCount, conditions, notes, user, movementUid, recordedAt, cost }) {
  if (!roastedId || !location || !container || !containerCount) throw bizError(400, 'Faltan campos requeridos');

  const createdAt = resolveRecordedAt(recordedAt);

  const roastedResult = await query(
    `SELECT rc.weight_kg, rb.lot_id FROM roasted_coffee rc
     JOIN roasting_batches rb ON rb.id = rc.roasting_id WHERE rc.id = ?`, [roastedId]
  );
  if (!roastedResult.rows.length) throw bizError(404, 'Café tostado no encontrado');

  const { lot_id: storageLotId, weight_kg: roastedWeightKg } = roastedResult.rows[0];
  if (storageLotId) await assertCanAdvance(query, storageLotId, 'in_storage_roasted');

  // Valida contra el maestro: activa, no bloqueada y apta para café tostado.
  const loc = await resolveLocationForIntake(location, 'roasted');

  const conditionsStr = (Array.isArray(conditions) && conditions.length) ? conditions.join(',') : null;
  const containers = parseInt(containerCount, 10) || 0;

  const stored = await withTransaction(async (tx) => {
    const result = await tx.query(
      `INSERT INTO roasted_coffee_inventory (roasted_id, location, location_id, container_type, container_count, storage_conditions, notes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'ready_for_packaging', COALESCE(?, datetime('now'))) RETURNING id`,
      [roastedId, loc.code, loc.id, container, containers, conditionsStr, notes || null, createdAt]
    );
    const storageId = result.rows[0].id;

    await tx.query('UPDATE roasted_coffee SET status = ? WHERE id = ?', ['stored', roastedId]);

    // La validación de capacidad de la ubicación ocurre aquí dentro: si el
    // estante no da, el registro de almacenamiento tampoco se guarda.
    await postMovement({
      type: 'receipt', to: loc.id, lotId: storageLotId || 'SIN-LOTE', stockState: 'roasted',
      qtyKg: roastedWeightKg, containerType: container, containerCount: containers,
      sourceTable: 'roasted_coffee_inventory', sourceId: storageId,
      reasonCode: 'roast_intake', notes: notes || null,
      movementUid: movementUid || `roasted-in:${storageId}`, user, performedAt: createdAt,
    }, tx);

    return { storageId, location: loc.code };
  });

  // Transporte desde la tostadora de regreso a la bodega de almacenamiento.
  const tracked = await trackCost({
    cost, lotId: storageLotId, costType: 'transport_to_warehouse', qtyKg: roastedWeightKg,
    sourceTable: 'roasted_coffee_inventory', sourceId: stored.storageId, recordedAt: createdAt, user,
  });

  return { ...stored, cost: tracked };
}

// ── 5.1 Detalle de almacenamiento tostado ────────────────────────────────────

export async function getRoastedStorageDetail(id) {
  const result = await query(
    `SELECT rci.id, rci.location, rci.container_type as container, rci.container_count,
            rci.storage_conditions as conditions, rci.notes, rci.created_at as storage_date,
            rc.weight_kg, rc.roast_level, rb.lot_id,
            ch.variety, ch.climate, ch.region, ch.altitude, ch.process, ch.aroma, ch.taste_notes
     FROM roasted_coffee_inventory rci
     LEFT JOIN roasted_coffee rc ON rci.roasted_id = rc.id
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
     LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
     WHERE rci.id = ?`, [id]
  );
  if (!result.rows.length) throw bizError(404, 'Almacenamiento no encontrado');

  const d = result.rows[0];
  return { ...d, conditions: d.conditions ? d.conditions.split(',') : [] };
}

// ── 6. Empaque ───────────────────────────────────────────────────────────────

export async function createPackaging({ roastedStorageId, acidity, body, balance, presentation, grindSize, packageSize, unitCount, notes, addToInventory, user, movementUid, recordedAt, bagSupplyId, labelSupplyId }) {
  if (!roastedStorageId || !acidity || !body || !balance || !presentation || !packageSize || !unitCount) {
    throw bizError(400, 'Faltan campos requeridos');
  }

  const createdAt = resolveRecordedAt(recordedAt);
  if (presentation === 'MOLIDO' && !grindSize) {
    throw bizError(400, 'Debe especificar tipo de molienda');
  }

  const notesClean = typeof notes === 'string' ? notes.trim().slice(0, 500) : null;

  const [acidityInt, bodyInt, balanceInt] = [parseInt(acidity, 10), parseInt(body, 10), parseInt(balance, 10)];
  if ([acidityInt, bodyInt, balanceInt].some(v => !Number.isInteger(v) || v < 1 || v > 5)) {
    throw bizError(400, 'Los atributos sensoriales deben ser enteros entre 1 y 5');
  }
  const score = parseFloat(((acidityInt + bodyInt + balanceInt) / 3).toFixed(2));

  const roastedResult = await query(
    `SELECT rci.*, rc.roast_level, rc.weight_kg, rb.lot_id,
            ch.region, ch.farm, ch.variety, ch.process, ch.aroma, ch.taste_notes
     FROM roasted_coffee_inventory rci
     LEFT JOIN roasted_coffee rc ON rci.roasted_id = rc.id
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
     LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
     WHERE rci.id = ?`, [roastedStorageId]
  );
  if (!roastedResult.rows.length) throw bizError(404, 'Café tostado no encontrado en inventario');
  const roastedInfo = roastedResult.rows[0];

  const unitCountNum = parseInt(unitCount, 10);
  if (!Number.isInteger(unitCountNum) || unitCountNum <= 0) throw bizError(400, 'Cantidad de unidades inválida');

  const availableWeightKg = parseFloat(roastedInfo.weight_kg) || 0;
  if (availableWeightKg <= 0) throw bizError(400, 'No hay peso disponible en este lote tostado');

  // Peso que consume este empaque. A granel, unitCount se expresa en kilos.
  let consumedKg;
  if (packageSize !== 'bulk') {
    const packageKg = PACKAGE_KG[packageSize];
    if (!packageKg) throw bizError(400, `Tamaño de paquete no reconocido: ${packageSize}`);
    consumedKg = parseFloat((unitCountNum * packageKg).toFixed(3));
    if (consumedKg > availableWeightKg) {
      throw bizError(400, `Peso requerido (${consumedKg} kg) supera el disponible (${availableWeightKg} kg)`, {
        unit_count: unitCountNum, package_size: packageSize, required_kg: consumedKg,
        available_kg: availableWeightKg, max_units: Math.floor(availableWeightKg / packageKg),
      });
    }
  } else {
    consumedKg = unitCountNum;
    if (consumedKg > availableWeightKg) {
      throw bizError(400, `Peso a granel (${consumedKg} kg) supera el disponible (${availableWeightKg} kg)`, {
        unit_count: unitCountNum, package_size: packageSize, required_kg: consumedKg,
        available_kg: availableWeightKg, max_units: Math.floor(availableWeightKg),
      });
    }
  }

  // Peso que queda tras este empaque. Si no alcanza para el paquete más
  // pequeño, el lote se cierra; si no, sigue disponible para empaques parciales.
  const remainingKg = parseFloat((availableWeightKg - consumedKg).toFixed(3));
  const minPackageKg = Math.min(...Object.values(PACKAGE_KG));
  const lotExhausted = remainingKg < minPackageKg;

  if (roastedInfo.lot_id) await assertCanAdvance(query, roastedInfo.lot_id, 'packaged');

  const packed = await withTransaction(async ({ query: txq }) => {
    const result = await txq(
      `INSERT INTO packaged_coffee (roasted_storage_id, acidity, body, balance, score, presentation, grind_size, package_size, unit_count, notes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'ready_for_sale', COALESCE(?, datetime('now'))) RETURNING id`,
      [roastedStorageId, acidityInt, bodyInt, balanceInt, score, presentation, grindSize || null, packageSize, unitCountNum, notesClean || null, createdAt]
    );

    // Descuento del peso consumido: sin esto el remanente del lote se perdía.
    if (roastedInfo.roasted_id) {
      await txq('UPDATE roasted_coffee SET weight_kg = ? WHERE id = ?', [remainingKg, roastedInfo.roasted_id]);
    }
    if (lotExhausted) {
      await txq('UPDATE roasted_coffee_inventory SET status = ? WHERE id = ?', ['packaged', roastedStorageId]);
    }

    // Salida del estante por el peso realmente consumido. Un empaque parcial
    // descuenta solo lo empacado; el remanente sigue contabilizado en bodega.
    if (roastedInfo.location_id && consumedKg > 0) {
      await postMovement({
        type: 'issue', from: roastedInfo.location_id,
        lotId: roastedInfo.lot_id || 'SIN-LOTE', stockState: 'roasted', qtyKg: consumedKg,
        containerCount: lotExhausted ? (parseInt(roastedInfo.container_count, 10) || 0) : 0,
        sourceTable: 'packaged_coffee', sourceId: result.rows[0].id,
        reasonCode: 'packaging', notes: notes || null,
        movementUid: movementUid || `pack-out:${result.rows[0].id}`, user, performedAt: createdAt,
      }, { query: txq });
    }

    let productId = null;
    let inventoryMovementCreated = false;

    if (addToInventory === true) {
      const suffix = crypto.randomBytes(3).toString('hex');
      productId = `CAFE-${roastedInfo.lot_id || 'GEN'}-${packageSize.replace(/[^a-zA-Z0-9-]/g, '')}-${suffix}`.substring(0, 50);
      // Nombre y datos legibles ("Huila Bourbon", "Lavado", "Medio"), no los
      // códigos del lote: el producto puede terminar en la tienda tal cual.
      const { name: productName, origin, process: harvestProcess, roast: roastLevel } = packagedProductFields({
        region: roastedInfo.region,
        variety: roastedInfo.variety,
        process: roastedInfo.process,
        roastLevel: roastedInfo.roast_level,
        presentation,
        grindSize,
      });
      // A granel la unidad de stock es 1 kg; en bolsa, el peso nominal en gramos.
      const weightUnit = packageSize === 'bulk' ? 'kg' : 'g';
      const weightValue = packageSize === 'bulk' ? 1 : packageSize === '1kg' ? 1000 : parseInt(packageSize, 10);

      await txq(
        `INSERT INTO products (id, name, category, origin, process, roast, price, cost, is_active, stock_quantity, stock_min, weight, weight_unit, created_at)
         VALUES (?, ?, 'cafe', ?, ?, ?, 0, 0, 0, ?, 0, ?, ?, COALESCE(?, datetime('now')))`,
        [productId, productName, origin, harvestProcess, roastLevel, unitCountNum, weightValue, weightUnit, createdAt]
      );
      await txq(
        `INSERT INTO inventory_movements (product_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, created_at)
         VALUES (?, 'entrada', ?, 0, ?, 'Café empacado para venta', ?, COALESCE(?, datetime('now')))`,
        [productId, unitCountNum, unitCountNum, roastedInfo.lot_id || 'packaging', createdAt]
      );
      inventoryMovementCreated = true;
    }

    // Consumo de insumos de empaque. Va dentro de la transacción porque
    // descuenta stock: si el empaque no se guarda, las bolsas no se gastaron.
    // A granel no hay bolsa ni etiqueta que consumir.
    const supplies = [];
    if (packageSize !== 'bulk') {
      for (const [supplyId, kind] of [[bagSupplyId, 'bag'], [labelSupplyId, 'label']]) {
        if (!supplyId) continue;
        supplies.push({
          kind,
          ...(await consumeSupply({
            supplyId, units: unitCountNum, lotId: roastedInfo.lot_id,
            sourceTable: 'packaged_coffee', sourceId: result.rows[0].id, user,
          }, { query: txq })),
        });
      }
    }

    return {
      packagedId: result.rows[0].id,
      productId, score, inventoryMovementCreated,
      lotId: roastedInfo.lot_id || null,
      consumedKg, remainingKg, lotExhausted, supplies,
    };
  });

  // Costo del empaque: bolsa y etiqueta se registran por separado para poder
  // leer el desglose, aunque el operario los vea sumados en el formulario.
  const costs = [];
  for (const supply of packed.supplies) {
    const tracked = await trackCost({
      cost: { amount: supply.totalCost, paymentMethod: 'caja' },
      lotId: packed.lotId,
      costType: supply.kind === 'bag' ? 'packaging_material' : 'labeling_material',
      qtyUnits: supply.units, supplyId: supply.supplyId,
      sourceTable: 'packaged_coffee', sourceId: packed.packagedId,
      recordedAt: createdAt, user,
    });
    if (tracked) costs.push({ ...tracked, name: supply.name, totalCost: supply.totalCost });
  }

  return {
    ...packed,
    packagingCostCop: packed.supplies.reduce((sum, s) => sum + s.totalCost, 0),
    costs,
  };
}

// ── Fincas escritas a mano ───────────────────────────────────────────────────

/**
 * Agrega al maestro una finca escrita a mano ("Otra finca") para que aparezca
 * en la lista la próxima vez. Queda a nombre de quien la registra y sin
 * publicar en el sitio; si el slug ya existe, no cambia nada.
 *
 * @param {{ slug: string, name?: string, region?: string, altitude?: number, user?: object }} farm
 * @param {object} [client]  cliente de transacción para componer con otras escrituras
 * @returns {Promise<boolean>} true si la creó
 */
export async function ensureFarm({ slug, name, region, altitude, user }, client = null) {
  const cleanName = typeof name === 'string' ? name.trim().slice(0, 160) : '';
  if (!slug || !cleanName || !user?.id) return false;
  const run = client ? client.query.bind(client) : query;
  try {
    const res = await run(
      `INSERT OR IGNORE INTO farms (caficultor_id, name, slug, region, altitude_min, is_published, created_at)
       VALUES (?, ?, ?, ?, ?, 0, datetime('now'))`,
      [user.id, cleanName, slug, region || 'COL', parseInt(altitude, 10) || null]
    );
    return Number(res.rowsAffected ?? 0) > 0;
  } catch (err) {
    // Sin la tabla de fincas (migración pendiente) el lote se registra igual.
    if (/no such table/i.test(err.message)) return false;
    throw err;
  }
}

// ── 7. Inventario inicial ────────────────────────────────────────────────────

/** Merma de tueste que se asume cuando no se sabe cuánto verde se tostó. */
export const OPENING_ROAST_LOSS_PCT = 16;

/** Ubicación de texto para los tramos del recorrido que no pasaron por el ledger. */
const OPENING_PLACEHOLDER = 'INVENTARIO-INICIAL';
const OPENING_NOTE = 'Inventario inicial';

const OPENING_STAGES = ['green', 'roasted', 'packaged'];

/**
 * Carga café que ya estaba en bodega antes de usar el sistema.
 *
 * El lote nace directamente en la etapa en que está hoy (verde en bodega,
 * tostado en bodega o ya empacado) para que aparezca en "Qué sigue" con su
 * siguiente paso. Las etapas anteriores se escriben con lo que se sabe y la
 * nota "Inventario inicial"; solo la existencia que hay hoy en un estante
 * entra al ledger de bodega (motivo `opening_balance`), porque es la única
 * que ocupa espacio. Todo va en una transacción: si el estante no da, no
 * queda un lote a medias.
 *
 * @returns {Promise<{lotId: string, stage: string, location: string|null, packaged?: object}>}
 */
export async function registerOpeningStock(input) {
  const {
    stage, farm, region, altitude, variety, process, climate, aroma, tasteNotes, harvestDate,
    kg, location, storageDate, notes,
    roastLevel, roastDate, greenKg, container, containerCount,
    presentation, grindSize, packageSize, unitCount, acidity, body, balance,
    productId, variantId, prelabeled, valueCop, farmName,
    user,
  } = input;

  if (!OPENING_STAGES.includes(stage)) throw bizError(400, 'Indique si el café está verde, tostado o empacado');
  if (!farm || !variety || !process) throw bizError(400, 'Faltan la finca, la variedad o el proceso');

  const note = [
    OPENING_NOTE,
    stage === 'packaged' && prelabeled ? PRELABELED_NOTE : '',
    typeof notes === 'string' ? notes.trim().slice(0, 400) : '',
  ].filter(Boolean).join('. ');

  // Valor del café que ya estaba en bodega. Es opcional y no lleva asiento:
  // se compró antes de usar el sistema, así que no salió de caja hoy. El
  // contador lo refleja como saldo inicial.
  const value = valueCop != null && valueCop !== '' ? Math.round(parseFloat(valueCop)) : null;
  if (value != null && (!isFinite(value) || value <= 0)) throw bizError(400, 'El valor del café debe ser un monto positivo');
  const createdHarvest = resolveRecordedAt(harvestDate);
  const createdStock = resolveRecordedAt(stage === 'green' ? storageDate : roastDate) || createdHarvest;
  const stockDay = recordedDay(createdStock) || new Date().toISOString().slice(0, 10);

  // Kilos que hay hoy. Empacado: se deducen de las bolsas.
  let stockKg;
  if (stage === 'packaged') {
    const units = parseInt(unitCount, 10);
    if (!Number.isInteger(units) || units <= 0) throw bizError(400, 'Indique cuántas bolsas hay');
    if (packageSize !== 'bulk' && !PACKAGE_KG[packageSize]) throw bizError(400, 'Tamaño de bolsa no reconocido');
    // El empaque se registra después de la transacción: lo que createPackaging
    // rechazaría se valida antes, para no dejar un tostado sin empacar.
    if (!['GRANO', 'MOLIDO'].includes(presentation)) throw bizError(400, 'Indique si el café está en grano o molido');
    if (presentation === 'MOLIDO' && !grindSize) throw bizError(400, 'Indique el tipo de molienda');
    for (const v of [acidity, body, balance]) {
      if (v != null && ![1, 2, 3, 4, 5].includes(parseInt(v, 10))) {
        throw bizError(400, 'Acidez, cuerpo y balance van de 1 a 5');
      }
    }
    stockKg = packageSize === 'bulk' ? units : parseFloat((units * PACKAGE_KG[packageSize]).toFixed(3));
  } else {
    stockKg = parseFloat(kg);
    if (!isFinite(stockKg) || stockKg <= 0) throw bizError(400, 'Indique cuántos kilos hay');
  }

  // Tostado o empacado: se reconstruye el tueste. Sin el verde que entró,
  // se asume la merma habitual para que la historia del lote cuadre.
  let roast = null;
  if (stage !== 'green') {
    if (!['LIGHT', 'MEDIUM', 'DARK'].includes(roastLevel)) throw bizError(400, 'Indique el nivel de tueste');
    let sent = greenKg != null && greenKg !== '' ? parseFloat(greenKg) : null;
    if (sent != null) {
      if (!isFinite(sent) || sent <= stockKg) {
        throw bizError(400, 'El café verde que se tostó debe pesar más que el tostado');
      }
      if (stockKg < sent * 0.6) throw bizError(400, 'La merma de tueste no puede pasar del 40 %');
    } else {
      sent = parseFloat((stockKg / (1 - OPENING_ROAST_LOSS_PCT / 100)).toFixed(3));
    }
    roast = {
      sentKg: sent,
      lossPct: parseFloat((((sent - stockKg) / sent) * 100).toFixed(2)),
    };
  }

  // Bolsas de un producto que ya está en la tienda: se suman a su stock en vez
  // de crear uno nuevo. Con variantes activas el stock vive en la variante.
  let target = null;
  if (stage === 'packaged' && productId) {
    const prod = await query('SELECT id, name FROM products WHERE id = ?', [productId]);
    if (!prod.rows.length) throw bizError(404, 'El producto de la tienda no existe');
    const variants = await query(
      'SELECT id FROM product_variants WHERE product_id = ? AND is_active = 1', [productId]
    ).catch(() => ({ rows: [] }));
    if (variants.rows.length) {
      if (!variantId || !variants.rows.some((v) => Number(v.id) === Number(variantId))) {
        throw bizError(400, 'Elija la presentación del producto (tamaño y molienda)');
      }
      target = { productId, variantId: Number(variantId), name: prod.rows[0].name };
    } else {
      target = { productId, variantId: null, name: prod.rows[0].name };
    }
  }

  // Solo el café verde o tostado ocupa un estante; el empacado vive en la tienda.
  const loc = stage === 'packaged' ? null : await resolveLocationForIntake(location, stage);
  const containers = parseInt(containerCount, 10) || 0;
  if (stage === 'roasted' && (!container || containers <= 0)) {
    throw bizError(400, 'Indique en qué está guardado el tostado y cuántos contenedores son');
  }

  // Mismo formato de código que la cosecha.
  let farmRegion = region;
  let farmAltitude = altitude;
  if (!farmRegion || !farmAltitude) {
    const info = FARM_MAP[farm];
    if (info) { farmRegion = farmRegion || info.region; farmAltitude = farmAltitude || info.altitude; }
  }
  const altitudeNum = parseInt(farmAltitude, 10) || null;
  const suffix = crypto.randomBytes(2).toString('hex').toUpperCase();
  const lotId = ['COL', farmRegion || 'COL', altitudeNum, variety, process, suffix].filter(Boolean).join('-');

  const stored = await withTransaction(async (tx) => {
    const harvest = await tx.query(
      `INSERT INTO coffee_harvests
         (lot_id, farm, region, altitude, variety, climate, process, aroma, taste_notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, ?, datetime('now'))) RETURNING id`,
      [lotId, farm, farmRegion || null, altitudeNum, variety, climate || 'TEMP', process,
       (aroma || '').trim(), (tasteNotes || '').trim(), createdHarvest, createdStock]
    );
    const harvestId = harvest.rows[0].id;

    if (farmName) {
      await ensureFarm({ slug: farm, name: farmName, region: farmRegion, altitude: altitudeNum, user }, tx);
    }

    if (value != null) {
      await tx.query(
        `INSERT INTO lot_costs
           (lot_id, stage, cost_type, amount_cop, qty_kg, qty_units, payment_method,
            source_table, source_id, notes, created_by, recorded_at, created_at)
         VALUES (?, 'harvest', 'other', ?, ?, ?, 'caja', 'coffee_harvests', ?, ?, ?, COALESCE(?, datetime('now')), datetime('now'))`,
        [lotId, value, stockKg, stage === 'packaged' ? parseInt(unitCount, 10) : null, harvestId,
         'Valor del inventario inicial (saldo inicial, sin asiento contable)', user?.id ?? null, createdStock]
      );
    }

    if (stage === 'green') {
      const green = await tx.query(
        `INSERT INTO green_coffee_inventory (harvest_id, lot_id, weight_kg, location, location_id, storage_date, notes, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now'))) RETURNING id`,
        [harvestId, lotId, stockKg, loc.code, loc.id, stockDay, note, createdStock]
      );
      await postMovement({
        type: 'receipt', to: loc.id, lotId, stockState: 'green', qtyKg: stockKg,
        sourceTable: 'green_coffee_inventory', sourceId: green.rows[0].id,
        reasonCode: 'opening_balance', notes: note,
        movementUid: `opening-green:${green.rows[0].id}`, user, performedAt: createdStock,
      }, tx);
      return { roastedStorageId: null };
    }

    // El verde que se tostó ya no está en bodega: queda en la historia sin
    // movimiento en el ledger, y su existencia calculada es cero.
    await tx.query(
      `INSERT INTO green_coffee_inventory (harvest_id, lot_id, weight_kg, location, storage_date, notes, created_at)
       VALUES (?, ?, ?, ?, ?, ?, COALESCE(?, datetime('now')))`,
      [harvestId, lotId, roast.sentKg, OPENING_PLACEHOLDER, stockDay, note, createdStock]
    );
    const batch = await tx.query(
      `INSERT INTO roasting_batches (lot_id, quantity_sent_kg, notes, status, created_at)
       VALUES (?, ?, ?, 'completed', COALESCE(?, datetime('now'))) RETURNING id`,
      [lotId, roast.sentKg, note, createdStock]
    );
    const roasted = await tx.query(
      `INSERT INTO roasted_coffee (roasting_id, roast_level, weight_kg, weight_loss_percent, observations, status, created_at)
       VALUES (?, ?, ?, ?, ?, 'stored', COALESCE(?, datetime('now'))) RETURNING id`,
      [batch.rows[0].id, roastLevel, stockKg, roast.lossPct, note, createdStock]
    );
    const storage = await tx.query(
      `INSERT INTO roasted_coffee_inventory (roasted_id, location, location_id, container_type, container_count, notes, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'ready_for_packaging', COALESCE(?, datetime('now'))) RETURNING id`,
      [roasted.rows[0].id, loc?.code ?? OPENING_PLACEHOLDER, loc?.id ?? null,
       container || (stage === 'packaged' ? 'PACKAGED' : null), containers, note, createdStock]
    );
    const roastedStorageId = storage.rows[0].id;

    if (loc) {
      await postMovement({
        type: 'receipt', to: loc.id, lotId, stockState: 'roasted', qtyKg: stockKg,
        containerType: container, containerCount: containers,
        sourceTable: 'roasted_coffee_inventory', sourceId: roastedStorageId,
        reasonCode: 'opening_balance', notes: note,
        movementUid: `opening-roasted:${roastedStorageId}`, user, performedAt: createdStock,
      }, tx);
    }
    return { roastedStorageId };
  });

  if (stage !== 'packaged') {
    return { lotId, stage, location: loc.code, kg: stockKg };
  }

  // Las bolsas pasan por el mismo empaque de siempre: crea el producto de la
  // tienda con su stock. Sin bodega de origen, no mueve el ledger.
  const packaged = await createPackaging({
    roastedStorageId: stored.roastedStorageId,
    acidity: acidity ?? 3, body: body ?? 3, balance: balance ?? 3,
    presentation, grindSize, packageSize, unitCount,
    notes: note, addToInventory: !target, recordedAt: roastDate || storageDate, user,
  });
  if (!target) return { lotId, stage, location: null, kg: stockKg, value, packaged };

  const units = parseInt(unitCount, 10);
  const stock = await addOpeningUnits({ ...target, units, lotId, user });
  return { lotId, stage, location: null, kg: stockKg, value, packaged: { ...packaged, productId: target.productId }, stock };
}

/**
 * Suma las bolsas del inventario inicial al stock de un producto (o variante)
 * de la tienda, con su movimiento en el libro, y lo propaga a MercadoLibre.
 */
async function addOpeningUnits({ productId, variantId, name, units, lotId, user }) {
  const result = await withTransaction(async (tx) => {
    const cur = variantId
      ? await tx.query('SELECT stock_quantity FROM product_variants WHERE id = ?', [variantId])
      : await tx.query('SELECT stock_quantity FROM products WHERE id = ?', [productId]);
    const before = Number(cur.rows[0]?.stock_quantity) || 0;
    const after = before + units;
    if (variantId) {
      await tx.query('UPDATE product_variants SET stock_quantity = ? WHERE id = ?', [after, variantId]);
    } else {
      await tx.query("UPDATE products SET stock_quantity = ?, updated_at = datetime('now') WHERE id = ?", [after, productId]);
    }
    await tx.query(
      `INSERT INTO inventory_movements
         (product_id, variant_id, movement_type, quantity, quantity_before, quantity_after, reason, reference, user_id)
       VALUES (?, ?, 'entrada', ?, ?, ?, ?, ?, ?)`,
      [productId, variantId, units, before, after, OPENING_NOTE, lotId, user?.id ?? null]
    );
    return { before, after };
  });
  scheduleStockSync([productId]);
  return { ...result, productId, variantId, name };
}

/**
 * Productos de café de la tienda con sus presentaciones, para que las bolsas
 * del inventario inicial se sumen al producto correcto.
 */
export async function listOpeningProducts() {
  const { rows: products } = await query(
    `SELECT id, name, is_active, stock_quantity, weight, weight_unit
       FROM products WHERE category = 'cafe' ORDER BY is_active DESC, name ASC LIMIT 200`
  );
  if (!products.length) return [];
  const { rows: variants } = await query(
    `SELECT id, product_id, size_label, grind_label, stock_quantity
       FROM product_variants WHERE is_active = 1 ORDER BY sort_order ASC, id ASC`
  ).catch(() => ({ rows: [] }));
  return products.map((p) => ({
    id: p.id,
    name: p.name,
    isActive: Number(p.is_active) === 1,
    stock: Number(p.stock_quantity) || 0,
    variants: variants
      .filter((v) => v.product_id === p.id)
      .map((v) => ({ id: Number(v.id), size: v.size_label, grind: v.grind_label, stock: Number(v.stock_quantity) || 0 })),
  }));
}

// ── Queries de lista ─────────────────────────────────────────────────────────

export async function getHarvests() {
  const { rows } = await query('SELECT * FROM coffee_harvests ORDER BY created_at DESC LIMIT 100');
  return rows;
}

export async function getGreenInventory() {
  const { rows } = await query('SELECT * FROM green_coffee_inventory ORDER BY created_at DESC LIMIT 100');
  return rows;
}

export async function getRoastingBatches() {
  const { rows } = await query(
    `SELECT * FROM roasting_batches WHERE status = ? ORDER BY created_at DESC LIMIT 100`, ['in_roasting']
  );
  return rows;
}

export async function getRoastedCoffee() {
  const { rows } = await query(
    `SELECT rci.id, rci.roasted_id, rci.location, rci.container_type, rci.container_count, rci.status,
            rc.roast_level, rc.weight_kg, rc.weight_loss_percent, rb.lot_id,
            COALESCE(ch.farm, '') as farm, COALESCE(ch.farm, '') as farm_name,
            COALESCE(ch.region, '') as region, COALESCE(ch.altitude, 0) as altitude,
            COALESCE(ch.variety, '') as variety, COALESCE(ch.climate, '') as climate,
            COALESCE(ch.process, '') as process, COALESCE(ch.aroma, '') as aroma,
            COALESCE(ch.taste_notes, '') as taste_notes, COALESCE(ch.taste_notes, '') as notes
     FROM roasted_coffee_inventory rci
     INNER JOIN roasted_coffee rc ON rci.roasted_id = rc.id
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
     LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
     WHERE rci.status = ? ORDER BY rci.created_at DESC LIMIT 100`, ['ready_for_packaging']
  );
  return rows;
}

export async function getRoastedForStorage() {
  const { rows } = await query(
    `SELECT rc.id, rc.roasting_id, rc.roast_level, rc.weight_kg, rc.weight_loss_percent,
            rc.actual_temp, rc.roast_time_minutes, rc.observations, rc.status, rb.lot_id,
            ch.farm, ch.farm as farm_name, ch.region, ch.altitude, ch.variety, ch.climate,
            ch.process, ch.aroma, ch.taste_notes, ch.taste_notes as notes
     FROM roasted_coffee rc
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
     LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
     WHERE rc.status = ? ORDER BY rc.created_at DESC LIMIT 100`, ['ready_for_storage']
  );
  return rows;
}

/**
 * Totales agregados para los KPIs de la página de empaque.
 * Se calculan en SQL para que no queden topados por el LIMIT 100 de las listas.
 */
export async function getPackagingStats() {
  const [roasted, packaged] = await Promise.all([
    query(
      `SELECT COUNT(*) as lots, COALESCE(SUM(rc.weight_kg), 0) as kg
       FROM roasted_coffee_inventory rci
       INNER JOIN roasted_coffee rc ON rci.roasted_id = rc.id
       WHERE rci.status = ?`, ['ready_for_packaging']
    ),
    query(
      `SELECT COUNT(*) as batches,
              COALESCE(SUM(CASE WHEN package_size = 'bulk' THEN 0 ELSE unit_count END), 0) as units,
              COALESCE(SUM(CASE WHEN package_size = 'bulk' THEN unit_count ELSE 0 END), 0) as bulk_kg
       FROM packaged_coffee WHERE status = ?`, ['ready_for_sale']
    ),
  ]);

  return {
    roastedLots:     Number(roasted.rows[0]?.lots) || 0,
    roastedKg:       parseFloat(roasted.rows[0]?.kg) || 0,
    packagedBatches: Number(packaged.rows[0]?.batches) || 0,
    packagedUnits:   Number(packaged.rows[0]?.units) || 0,
    packagedBulkKg:  parseFloat(packaged.rows[0]?.bulk_kg) || 0,
  };
}

export async function getPackaged() {
  const { rows } = await query(
    `SELECT * FROM packaged_coffee WHERE status = ? ORDER BY created_at DESC LIMIT 100`, ['ready_for_sale']
  );
  return rows;
}

export async function getLotStage(lotId) {
  const stage = await getCurrentStage(query, lotId);
  return { lot_id: lotId, stage, label: STAGE_LABELS[stage] ?? stage };
}

export async function getAllLots() {
  const queries = [
    query(`SELECT ch.id, ch.lot_id, ch.farm as farm_name, ch.variety, ch.region, ch.altitude,
                  ch.climate, ch.process, ch.aroma, ch.taste_notes as notes, ch.created_at,
                  'verde' as status, COALESCE(ci.weight_kg, 0) as weight
           FROM coffee_harvests ch
           LEFT JOIN green_coffee_inventory ci ON ch.lot_id = ci.lot_id
           ORDER BY ch.created_at DESC`),
    query(`SELECT rci.id, rb.lot_id, ch.farm as farm_name, ch.variety, ch.region, ch.altitude,
                  ch.climate, ch.process, ch.aroma, ch.taste_notes as notes, rci.created_at,
                  'tostado' as status, rc.weight_kg as weight
           FROM roasted_coffee_inventory rci
           JOIN roasted_coffee rc ON rci.roasted_id = rc.id
           JOIN roasting_batches rb ON rc.roasting_id = rb.id
           LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
           ORDER BY rci.created_at DESC`),
    query(`SELECT rc.id, rb.lot_id, ch.farm as farm_name, ch.variety, ch.region, ch.altitude,
                  ch.climate, ch.process, ch.aroma, ch.taste_notes as notes, rc.created_at,
                  'pendiente' as status, rc.weight_kg as weight
           FROM roasted_coffee rc
           LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
           LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
           WHERE rc.status = 'ready_for_storage'
           ORDER BY rc.created_at DESC`),
    query(`SELECT rb.id, rb.lot_id, ch.farm as farm_name, ch.variety, ch.region, ch.altitude,
                  ch.climate, ch.process, ch.aroma, ch.taste_notes as notes, rb.created_at,
                  'en_tostado' as status, rb.quantity_sent_kg as weight
           FROM roasting_batches rb
           LEFT JOIN coffee_harvests ch ON rb.lot_id = ch.lot_id
           WHERE rb.status = 'in_roasting'
           ORDER BY rb.created_at DESC`),
  ];

  const results = await Promise.allSettled(queries);
  const allLots = results.flatMap(r => r.status === 'fulfilled' ? r.value.rows : []);
  allLots.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  return {
    lots: allLots,
    total: allLots.length,
    breakdown: {
      verde:      allLots.filter(l => l.status === 'verde').length,
      en_tostado: allLots.filter(l => l.status === 'en_tostado').length,
      tostado:    allLots.filter(l => l.status === 'tostado').length,
      pendiente:  allLots.filter(l => l.status === 'pendiente').length,
    },
  };
}

// ── Deletes ──────────────────────────────────────────────────────────────────

export async function deleteHarvest(lotId) {
  const check = await query('SELECT id FROM coffee_harvests WHERE lot_id = ?', [lotId]);
  if (!check.rows.length) throw bizError(404, 'Lote no encontrado');

  await query('DELETE FROM green_coffee_inventory WHERE lot_id = ?', [lotId]);
  await query('DELETE FROM coffee_harvests WHERE lot_id = ?', [lotId]);
}

export async function deleteRoastedStorage(id) {
  const check = await query('SELECT id FROM roasted_coffee_inventory WHERE id = ?', [id]);
  if (!check.rows.length) throw bizError(404, 'Registro no encontrado');
  await query('DELETE FROM roasted_coffee_inventory WHERE id = ?', [id]);
}

export async function deleteRoastedCoffee(id) {
  const check = await query('SELECT id FROM roasted_coffee WHERE id = ?', [id]);
  if (!check.rows.length) throw bizError(404, 'Registro no encontrado');
  await query('DELETE FROM roasted_coffee WHERE id = ?', [id]);
}

export async function deleteRoastingBatch(id) {
  const check = await query('SELECT id FROM roasting_batches WHERE id = ?', [id]);
  if (!check.rows.length) throw bizError(404, 'Lote en tostado no encontrado');
  await query('DELETE FROM roasted_coffee WHERE roasting_id = ?', [id]);
  await query('DELETE FROM roasting_batches WHERE id = ?', [id]);
}

// ── Cupping SCA ──────────────────────────────────────────────────────────────

export async function getRoastedForCupping() {
  const { rows } = await query(
    `SELECT rc.id, rc.roast_level, rc.weight_kg, rb.lot_id,
            COALESCE(ch.variety, '') AS variety, COALESCE(ch.region,  '') AS region
     FROM roasted_coffee rc
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id
     LEFT JOIN coffee_harvests  ch ON rb.lot_id = ch.lot_id
     WHERE rc.status IN ('ready_for_storage', 'stored')
     ORDER BY rc.created_at DESC LIMIT 100`
  );
  return rows;
}

export async function getCuppings() {
  const { rows } = await query(
    `SELECT id, check_number,
            check_type, check_date, passed, overall_score,
            aroma_score, flavor_score, aftertaste_score, acidity_score,
            body_score, balance_score, uniformity_score, clean_cup_score, sweetness_score,
            defects_count, defects_found, moisture_percentage, color_agtron,
            observations, corrective_actions
     FROM production_quality_checks
     WHERE check_type IN ('post_tostado', 'catacion', 'final')
     ORDER BY check_date DESC LIMIT 50`
  );
  // El lote va dentro de check_number (CUP-<lote>-XXXX). Se extrae en JS: la
  // versión anterior usaba SUBSTRING ... FROM ... FOR, que SQLite no entiende.
  return rows.map((r) => ({ ...r, lot_id: lotFromCheckNumber(r.check_number) }));
}

export async function createCupping({
  roastedId, checkType, checkDate, userId,
  aromaScore, flavorScore, aftertasteScore, acidityScore,
  bodyScore, balanceScore, uniformityScore, cleanCupScore, sweetnessScore,
  defectsCount, defectsFound, moisturePercent, colorAgtron,
  observations, correctiveActions, passed,
}) {
  if (!roastedId || !checkDate) throw bizError(400, 'Faltan campos requeridos (roastedId, checkDate)');

  const lotCheck = await query('SELECT id FROM roasted_coffee WHERE id = ?', [roastedId]);
  if (!lotCheck.rows.length) throw bizError(404, 'Lote tostado no encontrado');

  const attrs = [aromaScore, flavorScore, aftertasteScore, acidityScore,
                 bodyScore, balanceScore, uniformityScore, cleanCupScore, sweetnessScore];
  const attrSum = attrs.reduce((sum, v) => sum + (parseFloat(v) || 0), 0);
  const finalScore = Math.max(0, attrSum - (parseInt(defectsCount) || 0) * 4);

  const lotRow = await query(
    `SELECT rb.lot_id FROM roasted_coffee rc
     LEFT JOIN roasting_batches rb ON rc.roasting_id = rb.id WHERE rc.id = ?`, [roastedId]
  );
  const lotId = lotRow.rows[0]?.lot_id || 'GEN';
  const checkNumber = `CUP-${lotId}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

  const result = await query(
    `INSERT INTO production_quality_checks (
       check_number, roast_batch_id, check_type, check_date, inspector_id,
       passed, overall_score,
       aroma_score, flavor_score, aftertaste_score, acidity_score,
       body_score, balance_score, uniformity_score, clean_cup_score, sweetness_score,
       defects_count, defects_found, moisture_percentage, color_agtron,
       observations, corrective_actions, created_at
     ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now')) RETURNING id`,
    [
      checkNumber, checkType || 'catacion', checkDate, userId,
      passed ? 1 : 0, finalScore.toFixed(2),
      aromaScore || null, flavorScore || null, aftertasteScore || null, acidityScore || null,
      bodyScore || null, balanceScore || null, uniformityScore || null, cleanCupScore || null, sweetnessScore || null,
      defectsCount || 0, defectsFound || null, moisturePercent || null, colorAgtron || null,
      observations || null, correctiveActions || null,
    ]
  );

  return { cuppingId: result.rows[0].id, checkNumber, overallScore: finalScore.toFixed(2), passed: !!passed };
}
