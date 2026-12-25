/**
 * Graphein design tokens.
 *
 * Flat, modern aesthetic: solid fills, minimal shadows, restrained radii, and a
 * teal accent. Two built-in themes (light/dark). Token values are literals so
 * this module stays dependency-free; charts combine these with the color module
 * for derived ramps and contrast.
 */

import { parseColor } from '../color/parse';
import { adaptPaletteForDarkBackground, categorical } from '../color/palettes';

export interface ThemeColors {
  /** Page/plot background. */
  background: string;
  /** Cards / elevated surfaces (KPI cards, tooltips, table headers). */
  surface: string;
  /** Primary text. */
  text: string;
  /** Secondary / muted text (axis labels, captions). */
  textMuted: string;
  /** Axis baseline color. */
  axis: string;
  /** Gridline color (lighter than the axis). */
  grid: string;
  /** Hairline borders. */
  border: string;
  /** Brand accent (selection, focus, primary series). */
  accent: string;
  /** Categorical series palette. */
  palette: string[];
  /** Positive / up semantics. */
  positive: string;
  /** Negative / down semantics. */
  negative: string;
}

export interface ThemeFontSizes {
  tiny: number;
  small: number;
  base: number;
  large: number;
  title: number;
}

export interface ThemeFontWeights {
  normal: number;
  medium: number;
  bold: number;
}

export interface ThemeFont {
  family: string;
  size: ThemeFontSizes;
  weight: ThemeFontWeights;
}

export interface ThemeSpacing {
  xs: number;
  sm: number;
  md: number;
  lg: number;
  xl: number;
}

export interface ThemeRadii {
  sm: number;
  md: number;
  lg: number;
}

export interface ThemeStrokes {
  thin: number;
  base: number;
  thick: number;
}

export interface ThemeTokens {
  name: string;
  dark: boolean;
  color: ThemeColors;
  font: ThemeFont;
  spacing: ThemeSpacing;
  radius: ThemeRadii;
  stroke: ThemeStrokes;
}

/** Non-fatal theme resolution warning. */
export interface ThemeWarning {
  /** Dot path to the invalid override token. */
  path: string;
  /** Human-readable warning. */
  message: string;
}

/** Theme resolution result with non-fatal warnings. */
export interface ResolvedTheme {
  /** Concrete theme tokens after applying valid overrides. */
  tokens: ThemeTokens;
  /** Non-fatal warnings for ignored invalid overrides. */
  warnings: ThemeWarning[];
}

/** A vibrant, accessible categorical palette tuned for the light theme. */
const LIGHT_PALETTE = categorical('graphein');

/** A hue-matched categorical palette retuned for the dark theme background. */
const DARK_PALETTE = adaptPaletteForDarkBackground(LIGHT_PALETTE, '#0b1220');

const FONT_FAMILY =
  'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif';

const SHARED = {
  font: {
    family: FONT_FAMILY,
    size: { tiny: 10, small: 11, base: 12, large: 14, title: 16 },
    weight: { normal: 400, medium: 500, bold: 600 },
  },
  spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
  radius: { sm: 4, md: 6, lg: 8 },
  stroke: { thin: 1, base: 1.5, thick: 2 },
} as const;

export const lightTheme: ThemeTokens = {
  name: 'light',
  dark: false,
  color: {
    background: '#ffffff',
    surface: '#f8fafc',
    text: '#0f172a',
    textMuted: '#64748b',
    axis: '#cbd5e1',
    grid: '#eef2f6',
    border: '#e2e8f0',
    accent: '#0d9488',
    palette: LIGHT_PALETTE,
    positive: '#16a34a',
    negative: '#dc2626',
  },
  ...SHARED,
};

export const darkTheme: ThemeTokens = {
  name: 'dark',
  dark: true,
  color: {
    background: '#0b1220',
    surface: '#111a2e',
    text: '#f1f5f9',
    textMuted: '#94a3b8',
    axis: '#334155',
    grid: '#1c2740',
    border: '#1e293b',
    accent: '#2dd4bf',
    palette: DARK_PALETTE,
    positive: '#22c55e',
    negative: '#f87171',
  },
  ...SHARED,
};

export const themes: Record<string, ThemeTokens> = {
  light: lightTheme,
  dark: darkTheme,
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Deep-merge a partial override onto a base token set (arrays replace). */
function deepMerge<T>(base: T, override: unknown): T {
  if (!isPlainObject(override)) return base;
  if (!isPlainObject(base)) return override as T;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(override)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    const baseValue = out[key];
    if (isPlainObject(baseValue) && isPlainObject(value)) {
      out[key] = deepMerge(baseValue, value);
    } else {
      out[key] = value;
    }
  }
  return out as T;
}

/** Deep-partial token overrides: arrays replace wholesale, nested objects merge key by key. */
export type TokenOverrides<T> = {
  [K in keyof T]?: T[K] extends readonly unknown[]
    ? T[K]
    : T[K] extends object
      ? TokenOverrides<T[K]>
      : T[K];
};

/** Named theme or nested token overrides; unspecified tokens retain their base values. */
export type ThemeInput = string | (TokenOverrides<ThemeTokens> & { base?: string });

function addInvalidColorWarning(warnings: ThemeWarning[], path: string): void {
  warnings.push({ path, message: `Invalid color token at ${path}; using the base theme value.` });
}

function addInvalidTokenWarning(warnings: ThemeWarning[], path: string): void {
  warnings.push({ path, message: `Invalid theme token at ${path}; using the base theme value.` });
}

function fallbackPaletteColor(base: readonly string[], index: number): string {
  return (
    base[index] ?? base[index % base.length] ?? '#000000'
  );
}

function sanitizeThemeOverride(
  base: ThemeTokens,
  override: Record<string, unknown>,
  warnings: ThemeWarning[],
): Record<string, unknown> {
  const sanitized = sanitizeObject(base as unknown as Record<string, unknown>, override, warnings, '');
  if (!isPlainObject(sanitized)) return {};
  return sanitized;
}

function sanitizeObject(
  base: Record<string, unknown>,
  override: Record<string, unknown>,
  warnings: ThemeWarning[],
  prefix: string,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(override)) {
    if (DANGEROUS_KEYS.has(key)) continue;
    if (!(key in base)) {
      sanitized[key] = value;
      continue;
    }
    const path = prefix ? `${prefix}.${key}` : key;
    const baseValue = base[key];
    const checked = sanitizeToken(baseValue, value, warnings, path);
    if (checked !== undefined) sanitized[key] = checked;
  }
  return sanitized;
}

function sanitizeToken(
  baseValue: unknown,
  value: unknown,
  warnings: ThemeWarning[],
  path: string,
): unknown {
  if (path === 'color.palette') {
    if (Array.isArray(value) && value.length > 0) {
      return value.map((entry, index) => {
        if (typeof entry === 'string' && parseColor(entry)) return entry;
        addInvalidColorWarning(warnings, `${path}.${index}`);
        return fallbackPaletteColor(baseValue as string[], index);
      });
    }
    addInvalidColorWarning(warnings, path);
    return baseValue;
  }
  if (path.startsWith('color.')) {
    if (typeof value === 'string' && parseColor(value)) return value;
    addInvalidColorWarning(warnings, path);
    return baseValue;
  }
  if (typeof baseValue === 'number') {
    // Sizes, weights and gaps: text also needs to be larger than nothing.
    if (typeof value === 'number' && Number.isFinite(value) && (value > 0 || (value === 0 && !path.startsWith('font.')))) return value;
    addInvalidTokenWarning(warnings, path);
    return baseValue;
  }
  if (typeof baseValue === 'boolean') {
    if (typeof value === 'boolean') return value;
    addInvalidTokenWarning(warnings, path);
    return baseValue;
  }
  if (typeof baseValue === 'string') {
    if (typeof value === 'string' && value.trim()) return value;
    addInvalidTokenWarning(warnings, path);
    return baseValue;
  }
  if (Array.isArray(baseValue)) {
    if (Array.isArray(value)) return value;
    addInvalidTokenWarning(warnings, path);
    return baseValue;
  }
  if (isPlainObject(baseValue)) {
    if (!isPlainObject(value)) {
      if (path === 'color') addInvalidColorWarning(warnings, path);
      else addInvalidTokenWarning(warnings, path);
      return baseValue;
    }
    return sanitizeObject(baseValue, value, warnings, path);
  }
  return value;
}

/**
 * Resolve a theme reference into concrete tokens.
 * - a name ('light' | 'dark') selects a built-in theme
 * - an object deep-merges onto a base theme (override.base or override.dark picks it)
 */
export function resolveTheme(theme?: ThemeInput): ThemeTokens {
  return resolveThemeChecked(theme).tokens;
}

/**
 * Resolve a theme reference into concrete tokens plus non-fatal warnings for
 * invalid color overrides that fell back to the selected base theme.
 */
export function resolveThemeChecked(theme?: ThemeInput): ResolvedTheme {
  if (theme == null) return { tokens: lightTheme, warnings: [] };
  if (typeof theme === 'string') return { tokens: themes[theme] ?? lightTheme, warnings: [] };
  const baseName = typeof theme.base === 'string' ? theme.base : theme.dark === true ? 'dark' : 'light';
  const base = themes[baseName] ?? lightTheme;
  const override: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(theme)) {
    if (key !== 'base' && !DANGEROUS_KEYS.has(key)) override[key] = value;
  }
  const warnings: ThemeWarning[] = [];
  const sanitized = sanitizeThemeOverride(base, override, warnings);
  return { tokens: deepMerge(base, sanitized), warnings };
}
