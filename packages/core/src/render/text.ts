/**
 * Text measurement using a shared offscreen canvas context. Falls back to a
 * rough heuristic when no canvas is available (SSR/test). In a non-DOM
 * environment (e.g. `@graphein/node`) a real 2D context can be injected via
 * {@link setMeasureContext} so layout uses true font metrics.
 */

let measureCtx: CanvasRenderingContext2D | null | undefined;
let injectedCtx: CanvasRenderingContext2D | null = null;

interface GraphemeSegmenter {
  segment(text: string): Iterable<{ segment: string; index: number }>;
}

const intl: typeof Intl & {
  Segmenter?: new (locales?: string[], options?: { granularity: 'grapheme' }) => GraphemeSegmenter;
} = Intl;
const segmenter = intl.Segmenter
  ? new intl.Segmenter(undefined, { granularity: 'grapheme' })
  : null;
const COMBINING = /\p{Mark}/u;

function graphemeEnds(text: string): number[] {
  if (segmenter) {
    return Array.from(segmenter.segment(text), (part) => part.index + part.segment.length);
  }
  const ends: number[] = [];
  let offset = 0;
  let previous = 0;
  let regionalCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    const regional = code >= 0x1f1e6 && code <= 0x1f1ff;
    const continuation =
      COMBINING.test(ch) ||
      code === 0x200d ||
      previous === 0x200d ||
      (code >= 0x1f3fb && code <= 0x1f3ff) ||
      (regional && regionalCount % 2 === 1) ||
      (previous === 13 && code === 10);
    offset += ch.length;
    if (continuation && ends.length) ends[ends.length - 1] = offset;
    else ends.push(offset);
    regionalCount = regional ? regionalCount + 1 : 0;
    previous = code;
  }
  return ends;
}

/**
 * Provide a 2D context used to measure text advance widths when no DOM is
 * available (headless rendering). Pass `null` to clear and fall back to the
 * DOM canvas / heuristic. The context's `font` is overwritten on each measure,
 * so use a dedicated measurement context rather than your drawing context.
 */
export function setMeasureContext(ctx: CanvasRenderingContext2D | null): () => void {
  const previous = injectedCtx;
  injectedCtx = ctx;
  return () => {
    injectedCtx = previous;
  };
}

function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (injectedCtx) return injectedCtx;
  if (measureCtx !== undefined) return measureCtx;
  try {
    measureCtx = document.createElement('canvas').getContext('2d');
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export interface TextMetricsLite {
  width: number;
}

/**
 * Advance-width factor for a character when no canvas is available.
 *
 * Latin text averages ~0.55em per character, but CJK, Hangul and other
 * full-width glyphs occupy a full em — assuming 0.55 for them under-measures a
 * label by nearly half, which silently mis-sizes every gutter that depends on it.
 */
function fallbackCharWidth(code: number): number {
  // CJK ideographs, Hangul, Hiragana/Katakana, and full-width forms.
  const wide =
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    code > 0xffff; // astral plane: emoji and rare ideographs
  return wide ? 1 : 0.55;
}

/** Measure the advance width of `text` rendered with the given CSS `font`. */
export function measureText(text: string, font: string): TextMetricsLite {
  const ctx = getMeasureCtx();
  if (!ctx) {
    const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font);
    const size = sizeMatch ? parseFloat(sizeMatch[1]) : 12;
    let ems = 0;
    for (const ch of text) {
      const code = ch.codePointAt(0) ?? 0;
      if (COMBINING.test(ch) || code === 0x200d) continue;
      ems += fallbackCharWidth(code);
    }
    return { width: ems * size };
  }
  ctx.font = font;
  return { width: ctx.measureText(text).width };
}

/** Build a CSS font shorthand string. */
export function fontString(
  size: number,
  family: string,
  weight: number | string = 400,
  style = 'normal',
): string {
  return `${style} ${weight} ${size}px ${family}`;
}

/**
 * Truncate `text` with a trailing ellipsis so it fits within `maxWidth` px when
 * drawn in the given CSS `font`. Returns the original string if it already fits,
 * or an empty string if not even the ellipsis fits.
 */
export function ellipsize(text: string, maxWidth: number, font: string): string {
  if (maxWidth <= 0 || text.length === 0) return '';
  if (measureText(text, font).width <= maxWidth) return text;
  const ellipsis = '…';
  const ellipsisW = measureText(ellipsis, font).width;
  if (ellipsisW > maxWidth) return '';
  const ends = graphemeEnds(text);
  let lo = 0;
  let hi = ends.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (measureText(text.slice(0, ends[mid - 1]) + ellipsis, font).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo === 0 ? 0 : ends[lo - 1]) + ellipsis;
}
