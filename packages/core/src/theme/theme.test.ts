import { describe, it, expect } from 'vitest';
import {
  resolveTheme,
  resolveThemeChecked,
  lightTheme,
  darkTheme,
  type ThemeInput,
} from './tokens';

describe('resolveTheme', () => {
  it('defaults to the light theme', () => {
    expect(resolveTheme()).toBe(lightTheme);
  });

  it('selects a built-in theme by name', () => {
    expect(resolveTheme('dark')).toBe(darkTheme);
    expect(resolveTheme('light')).toBe(lightTheme);
  });

  it('falls back to light for unknown names', () => {
    expect(resolveTheme('nope')).toBe(lightTheme);
  });

  it('deep-merges overrides onto a base', () => {
    const t = resolveTheme({ base: 'dark', color: { accent: '#ff0000' } });
    expect(t.dark).toBe(true);
    expect(t.color.accent).toBe('#ff0000');
    // untouched tokens preserved from the dark base
    expect(t.color.background).toBe(darkTheme.color.background);
    expect(t.font.family).toBe(darkTheme.font.family);
  });

  it('accepts typed nested overrides without requiring unrelated tokens', () => {
    const input: ThemeInput = {
      base: 'dark',
      font: { size: { title: 20 } },
      color: { accent: '#ff0000' },
      spacing: { sm: 10 },
    };
    const tokens = resolveTheme(input);
    expect(tokens.font.size.title).toBe(20);
    expect(tokens.font.size.small).toBe(darkTheme.font.size.small);
    expect(tokens.font.weight).toEqual(darkTheme.font.weight);
    expect(tokens.spacing).toEqual({ ...darkTheme.spacing, sm: 10 });
  });

  it('does not mutate the base theme', () => {
    const before = darkTheme.color.accent;
    resolveTheme({ base: 'dark', color: { accent: '#123456' } });
    expect(darkTheme.color.accent).toBe(before);
  });

  it('every palette color is a hex string', () => {
    for (const theme of [lightTheme, darkTheme]) {
      for (const c of theme.color.palette) {
        expect(c).toMatch(/^#[0-9a-fA-F]{6}$/);
      }
    }
  });

  it('falls back and warns on invalid color overrides', () => {
    const res = resolveThemeChecked({
      base: 'dark',
      color: {
        background: 'not-a-color',
        accent: '#ff0000',
        palette: ['#00ff00', 'also-not-a-color'],
      },
    });
    expect(res.tokens.color.background).toBe(darkTheme.color.background);
    expect(res.tokens.color.accent).toBe('#ff0000');
    expect(res.tokens.color.palette).toEqual(['#00ff00', darkTheme.color.palette[1]]);
    expect(res.warnings.map((w) => w.path)).toEqual(['color.background', 'color.palette.1']);
    expect(
      resolveTheme({ base: 'dark', color: { background: 'not-a-color' } }).color.background,
    ).toBe(darkTheme.color.background);
  });

  it('reports an empty palette and preserves a usable theme palette', () => {
    const result = resolveThemeChecked({ base: 'dark', color: { palette: [] } });
    expect(result.tokens.color.palette).toEqual(darkTheme.color.palette);
    expect(result.warnings).toEqual([
      {
        path: 'color.palette',
        message: 'Invalid color token at color.palette; using the base theme value.',
      },
    ]);
  });

  it('ignores dangerous keys during deep merge without polluting prototypes', () => {
    const polluted = JSON.parse('{"color":{"__proto__":{"polluted":"yes"},"constructor":{"polluted":"yes"},"accent":"#ff0000"}}');
    const result = resolveThemeChecked(polluted);
    expect(result.tokens.color.accent).toBe('#ff0000');
    expect((result.tokens.color as unknown as { polluted?: string }).polluted).toBeUndefined();
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  });

  it('warns and falls back for invalid non-color token override types', () => {
    const result = resolveThemeChecked({
      font: { family: '', size: { title: Number.NaN, base: 18 } },
      spacing: { sm: 'wide' as unknown as number },
      stroke: { thick: Infinity },
      dark: 'yes' as unknown as boolean,
    });

    expect(result.tokens.font.family).toBe(lightTheme.font.family);
    expect(result.tokens.font.size.title).toBe(lightTheme.font.size.title);
    expect(result.tokens.font.size.base).toBe(18);
    expect(result.tokens.spacing.sm).toBe(lightTheme.spacing.sm);
    expect(result.tokens.stroke.thick).toBe(lightTheme.stroke.thick);
    expect(result.tokens.dark).toBe(lightTheme.dark);
    expect(result.warnings.map((w) => w.path)).toEqual([
      'font.family',
      'font.size.title',
      'spacing.sm',
      'stroke.thick',
      'dark',
    ]);
  });
});
