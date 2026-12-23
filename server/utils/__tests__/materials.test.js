import { describe, it, expect } from 'vitest';
import {
  validateWriteOff, writeOffProblems, bulkReasonLabel, writeOffLabel, variantLabel, WRITE_OFF_REASONS, MOVEMENT_KINDS,
  MOVEMENT_KIND_LABEL, MOVEMENT_KIND_STATUS,
} from '../materials.js';

describe('validateWriteOff', () => {
  const ok = { material: 'bulk', reason: 'damage', quantity: 2.5 };

  it('acepta kg con decimales en café a granel', () => {
    expect(validateWriteOff(ok)).toBeNull();
  });

  it('exige unidades enteras en productos e insumos', () => {
    expect(validateWriteOff({ ...ok, material: 'product' })).toMatch(/unidades enteras/);
    expect(validateWriteOff({ ...ok, material: 'supply', quantity: 3 })).toBeNull();
  });

  it('rechaza cantidades vacías, cero o negativas', () => {
    for (const quantity of [0, -1, '', null, 'abc']) {
      expect(validateWriteOff({ ...ok, quantity })).toMatch(/mayor que cero/);
    }
  });

  it('solo admite motivos de la lista cerrada', () => {
    expect(validateWriteOff({ ...ok, reason: 'robo' })).toMatch(/motivo/);
    expect(validateWriteOff({ ...ok, material: 'otro' })).toMatch(/material/);
  });

  it('"Otro" necesita una nota de al menos 5 caracteres', () => {
    expect(validateWriteOff({ ...ok, reason: 'other' })).toMatch(/describa/);
    expect(validateWriteOff({ ...ok, reason: 'other', notes: '  abc ' })).toMatch(/describa/);
    expect(validateWriteOff({ ...ok, reason: 'other', notes: 'Se mojó en la bodega' })).toBeNull();
  });

  it('limita la nota', () => {
    expect(validateWriteOff({ ...ok, notes: 'x'.repeat(501) })).toMatch(/500/);
  });
});

describe('etiquetas', () => {
  it('motivos de bodega: pipeline, bajas y conteos', () => {
    expect(bulkReasonLabel('sent_to_roasting')).toBe('Envío a tostión');
    expect(bulkReasonLabel('writeoff:expired')).toBe('Vencido');
    expect(bulkReasonLabel('writeoff:desconocido')).toBe('Baja');
    expect(bulkReasonLabel('count:CC-0007')).toBe('Conteo CC-0007');
    expect(bulkReasonLabel('codigo_nuevo')).toBe('codigo_nuevo');
    expect(bulkReasonLabel(null)).toBeNull();
  });

  it('cada motivo de baja tiene etiqueta y cada tipo de movimiento su texto y estado', () => {
    for (const r of WRITE_OFF_REASONS) expect(writeOffLabel(r.code)).toBe(r.label);
    for (const k of MOVEMENT_KINDS) {
      expect(MOVEMENT_KIND_LABEL[k]).toBeTruthy();
      expect(MOVEMENT_KIND_STATUS[k]).toBeTruthy();
    }
  });

  it('presentación legible', () => {
    expect(variantLabel({ size_label: '250g', grind_label: 'Grano Entero' })).toBe('250g · Grano Entero');
    expect(variantLabel({ size_label: '500g', grind_label: null })).toBe('500g');
    expect(variantLabel({})).toBeNull();
  });
});


describe('writeOffProblems', () => {
  it('devuelve todos los campos con problema a la vez', () => {
    const fields = writeOffProblems({ material: 'product', reason: '', quantity: '', notes: '' }).map((p) => p.field);
    expect(fields).toEqual(['quantity', 'reason']);
  });

  it('con "Otro" sin nota marca la nota', () => {
    const out = writeOffProblems({ material: 'bulk', reason: 'other', quantity: 1, notes: '' });
    expect(out).toEqual([{ field: 'notes', message: expect.stringMatching(/describa/) }]);
  });
});
