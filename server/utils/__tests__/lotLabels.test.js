// Tests de server/utils/lotLabels.js
// Ejecutar con: npm test

import { describe, it, expect } from 'vitest';
import { codeLabel, packagedProductFields, PROCESS_LABELS, REGION_LABELS } from '../lotLabels.js';

describe('codeLabel', () => {
  it('traduce el código sin importar mayúsculas ni espacios', () => {
    expect(codeLabel(REGION_LABELS, 'HUI')).toBe('Huila');
    expect(codeLabel(REGION_LABELS, ' hui ')).toBe('Huila');
  });

  it('devuelve el texto tal cual si no es un código conocido', () => {
    expect(codeLabel(PROCESS_LABELS, 'Honey')).toBe('Honey');
  });

  it('vacío o nulo da null', () => {
    expect(codeLabel(PROCESS_LABELS, null)).toBeNull();
    expect(codeLabel(PROCESS_LABELS, '  ')).toBeNull();
  });
});

describe('packagedProductFields', () => {
  it('arma el producto del lote COL-HUI-1800-BOB-HUM en grano', () => {
    expect(packagedProductFields({
      region: 'HUI', variety: 'BOB', process: 'HUM', roastLevel: 'MEDIUM', presentation: 'GRANO',
    })).toEqual({ name: 'Huila Bourbon', origin: 'Huila', process: 'Lavado', roast: 'Medio' });
  });

  it('el molido lleva la molienda en el nombre', () => {
    const f = packagedProductFields({ region: 'NAR', variety: 'CAT', presentation: 'MOLIDO', grindSize: 'MEDIUM-FINE' });
    expect(f.name).toBe('Nariño Caturra, molienda media fina');
    expect(packagedProductFields({ region: 'NAR', variety: 'CAT', presentation: 'MOLIDO' }).name)
      .toBe('Nariño Caturra, molido');
  });

  it('acepta el tueste en minúsculas como lo guarda la tostión', () => {
    expect(packagedProductFields({ region: 'HUI', variety: 'GER', roastLevel: 'dark' }).roast).toBe('Oscuro');
  });

  it('sin datos del lote cae a valores neutros, nunca a códigos vacíos', () => {
    expect(packagedProductFields({})).toEqual({ name: 'Café de Colombia', origin: 'Colombia', process: null, roast: 'Medio' });
    expect(packagedProductFields({ region: 'HUI' }).name).toBe('Café de Huila');
  });
});
