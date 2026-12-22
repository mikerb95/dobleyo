import { describe, it, expect } from 'vitest';
import { esc, safeUrl } from '../html.ts';

describe('esc', () => {
  it('neutraliza una etiqueta con evento', () => {
    expect(esc('<img src=x onerror="alert(1)">')).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  });

  it('escapa ampersand y comillas simples sin tocar las tildes', () => {
    expect(esc("Café & 'Finca La Esperanza'")).toBe('Café &amp; &#39;Finca La Esperanza&#39;');
  });

  it('convierte null y undefined en texto vacío, y los números en texto', () => {
    expect(esc(null)).toBe('');
    expect(esc(undefined)).toBe('');
    expect(esc(42)).toBe('42');
  });
});

describe('safeUrl', () => {
  it('deja pasar enlaces https', () => {
    expect(safeUrl('https://federaciondecafeteros.org/precio.pdf'))
      .toBe('https://federaciondecafeteros.org/precio.pdf');
  });

  it('bloquea javascript: y data:', () => {
    expect(safeUrl('javascript:alert(1)')).toBe('#');
    expect(safeUrl(' JavaScript:alert(1)')).toBe('#');
    expect(safeUrl('data:text/html,<b>x</b>')).toBe('#');
  });

  it('devuelve # para valores vacíos', () => {
    expect(safeUrl('')).toBe('#');
    expect(safeUrl(null)).toBe('#');
  });

  it('codifica las comillas para que no cierren el atributo', () => {
    expect(safeUrl('https://ejemplo.com/a"b')).not.toContain('"');
  });
});
