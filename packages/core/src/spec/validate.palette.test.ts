import { describe, expect, it } from 'vitest';
import { CHART_TYPES } from './types';
import { starterSpec } from './templates';
import { repairSpec } from './repair';
import { validateSpec } from './validate';

describe('palette validation', () => {
  it.each(CHART_TYPES)('rejects an empty categorical palette before rendering %s', (type) => {
    const result = validateSpec({ ...starterSpec(type), palette: [] });
    expect(result.valid).toBe(false);
    expect(result.errors).toContainEqual(expect.objectContaining({
      path: 'palette', requiresDecision: true, message: expect.stringContaining('at least one color'),
    }));
  });

  it('keeps supported named, omitted, and explicit color palettes valid', () => {
    for (const palette of [undefined, 'colorblind', ['#fff'], ['teal', '#12abef', 'rgb(10, 20, 30)']]) {
      expect(validateSpec({ ...starterSpec('bar'), palette }).errors).toEqual([]);
    }
  });

  it('points to invalid color entries and malformed palette shapes', () => {
    const entries = validateSpec({ ...starterSpec('bar'), palette: ['#fff', 'not-a-color', 42, '#xyz'] });
    expect(entries.errors.map((finding) => finding.path)).toEqual(['palette[1]', 'palette[2]', 'palette[3]']);
    expect(validateSpec({ ...starterSpec('bar'), palette: {} }).errors[0].path).toBe('palette');
  });

  it('discloses the established empty theme-palette fallback without silently patching it', () => {
    const input = { ...starterSpec('bar'), theme: { base: 'dark', color: { palette: [] } } };
    const result = validateSpec(input);
    expect(result.valid).toBe(true);
    expect(result.warnings).toContainEqual(expect.objectContaining({
      path: 'theme.color.palette', rule: 'empty-theme-palette', severity: 'warning', requiresDecision: true,
    }));
    expect(repairSpec(input).applied).toEqual([]);
    expect(input.theme.color.palette).toEqual([]);
  });

  it('preserves palette paths and descriptive severity through dashboards', () => {
    const invalid = validateSpec({
      type: 'dashboard',
      views: [{ id: 'chart', spec: { ...starterSpec('bar'), palette: [] } }],
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors).toContainEqual(expect.objectContaining({
      path: 'views[0].spec.palette', requiresDecision: true,
    }));
    const fallback = validateSpec({
      type: 'dashboard',
      theme: { color: { palette: [] } },
      views: [{ id: 'chart', spec: { ...starterSpec('bar'), theme: { color: { palette: [] } } } }],
    });
    expect(fallback.valid).toBe(true);
    expect(fallback.warnings).toContainEqual(expect.objectContaining({
      path: 'theme.color.palette', rule: 'empty-theme-palette', severity: 'warning',
    }));
    expect(fallback.warnings).toContainEqual(expect.objectContaining({
      path: 'views[0].spec.theme.color.palette', rule: 'empty-theme-palette', severity: 'warning',
    }));
  });

  it('leaves an explicit empty palette for a caller decision during repair', () => {
    const input = { ...starterSpec('bar'), palette: [] };
    const repaired = repairSpec(input, { level: 'data' });
    expect(repaired.applied).toEqual([]);
    expect(repaired.remaining).toContainEqual(expect.objectContaining({ path: 'palette' }));
    expect(input.palette).toEqual([]);
  });
});
