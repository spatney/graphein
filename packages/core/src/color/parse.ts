import type { RGBA } from '../types';
import { clamp01, oklabToRgb, oklchToOklab } from './convert';
import { namedColorHex } from './names';

function hslToRgb(h: number, s: number, l: number): { r: number; g: number; b: number } {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255),
  };
}

function parseHex(hex: string): RGBA | null {
  const h = hex.slice(1);
  if (!/^[\da-f]+$/i.test(h)) return null;
  const expand = (s: string) => parseInt(s.length === 1 ? s + s : s, 16);
  if (h.length === 3 || h.length === 4) {
    const r = expand(h[0]);
    const g = expand(h[1]);
    const b = expand(h[2]);
    const a = h.length === 4 ? expand(h[3]) / 255 : 1;
    return { r, g, b, a };
  }
  if (h.length === 6 || h.length === 8) {
    const r = parseInt(h.slice(0, 2), 16);
    const g = parseInt(h.slice(2, 4), 16);
    const b = parseInt(h.slice(4, 6), 16);
    const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
    if ([r, g, b, a].some((value) => !Number.isFinite(value))) return null;
    return { r, g, b, a };
  }
  return null;
}

/** A channel token as a number; a percentage is scaled so that 100% equals `full`, and `none` is 0. */
function channel(token: string, full: number): number {
  if (token === 'none') return 0;
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?%?$/.test(token)) return NaN;
  return token.endsWith('%') ? (Number(token.slice(0, -1)) / 100) * full : Number(token);
}

const DEGREES_PER_UNIT: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

/** A hue angle in degrees. */
function hue(token: string): number {
  const unit = /(deg|grad|rad|turn)$/.exec(token)?.[1];
  return unit ? channel(token.slice(0, -unit.length), NaN) * DEGREES_PER_UNIT[unit] : channel(token, NaN);
}

const channel255 = (value: number): number => Math.round(Math.max(0, Math.min(255, value)));

/** Opaque color for the three channel tokens of a CSS color function. */
function parseFunction(kind: string, [first, second, third]: string[]): Omit<RGBA, 'a'> {
  switch (kind) {
    case 'rgb':
      return {
        r: channel255(channel(first, 255)),
        g: channel255(channel(second, 255)),
        b: channel255(channel(third, 255)),
      };
    case 'hsl':
      // Bare saturation and lightness numbers are percentages: hsl(210 50 40).
      return hslToRgb(hue(first), clamp01(channel(second, 100) / 100), clamp01(channel(third, 100) / 100));
    case 'oklab':
      return oklabToRgb({ L: clamp01(channel(first, 1)), a: channel(second, 0.4), b: channel(third, 0.4) });
    default:
      return oklabToRgb(
        oklchToOklab({
          L: clamp01(channel(first, 1)),
          C: Math.max(0, channel(second, 0.4)),
          h: (hue(third) * Math.PI) / 180,
        }),
      );
  }
}

/**
 * Parse a CSS color string into RGBA (r,g,b in 0..255, a in 0..1).
 * Supports every CSS color name, hex (#rgb/#rgba/#rrggbb/#rrggbbaa), and
 * rgb()/hsl()/oklch()/oklab() with commas or spaces, percentages, angle units
 * and an optional alpha. Returns null when unparseable.
 */
export function parseColor(input: string): RGBA | null {
  if (typeof input !== 'string') return null;
  const str = input.trim().toLowerCase();
  if (str === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (str.startsWith('#')) return parseHex(str);

  const fn = /^(?:(rgb|hsl)a?|(oklch|oklab))\(([^)]+)\)$/.exec(str);
  if (!fn) {
    const hex = namedColorHex(str);
    return hex === undefined ? null : parseHex(`#${hex}`);
  }
  const tokens = fn[3].split(/[,/\s]+/).filter((token) => token !== '');
  if (tokens.length < 3 || tokens.length > 4) return null;
  const { r, g, b } = parseFunction(fn[1] ?? fn[2], tokens);
  const a = tokens[3] === undefined ? 1 : clamp01(channel(tokens[3], 1));
  return Number.isNaN(r + g + b + a) ? null : { r, g, b, a };
}
