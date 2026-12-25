/**
 * Text measurement using a shared offscreen canvas context, on the page or in a
 * worker. Where there is none (Node), headless rendering measures with the context
 * it draws on, or with one injected via {@link setMeasureContext}. Without any
 * canvas at all, widths come from the default typeface or a rough heuristic.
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
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    measureCtx = canvas.getContext('2d') as CanvasRenderingContext2D | null;
  } catch {
    measureCtx = null;
  }
  return measureCtx;
}

export interface TextMetricsLite {
  width: number;
}

/** Advance widths (1/100 em) of printable ASCII, from the space on, in Inter, the default typeface. */
const ASCII_WIDTHS = [
  28, 29, 47, 63, 64, 98, 64, 30, 37, 37, 50, 66, 29, 46, 29, 36, 63, 41, 61, 62, 65, 59, 62, 57, 62, 62, 29, 30, 66, 66, 66, 51,
  97, 69, 65, 73, 72, 60, 59, 75, 74, 27, 57, 67, 57, 90, 75, 77, 64, 77, 64, 64, 65, 74, 69, 99, 68, 68, 63, 37, 36, 37, 47, 46,
  32, 56, 61, 57, 61, 58, 37, 61, 59, 24, 24, 55, 24, 88, 59, 60, 61, 61, 38, 53, 33, 59, 56, 82, 55, 56, 55, 43, 33, 43, 66,
];

/** What measuring needs of a context. */
type Ruler = Pick<CanvasRenderingContext2D, 'font' | 'measureText'>;

/** Measures with a context that is also drawn on, so its font has to survive. */
function borrowed(ctx: CanvasRenderingContext2D): Ruler {
  return {
    font: '',
    measureText(text) {
      const { font } = ctx;
      ctx.font = this.font;
      const metrics = ctx.measureText(text);
      ctx.font = font;
      return metrics;
    },
  };
}

/**
 * Run `fn` with the best text measurement available: real metrics when there is a
 * canvas or `drawing` can measure, otherwise the default typeface's own widths.
 * Vector output from a runtime without a canvas then lays out almost as it would
 * in a browser.
 */
export function withTextMeasurement<T>(fn: () => T, drawing?: CanvasRenderingContext2D): T {
  if (getMeasureCtx()) return fn();
  const context = typeof drawing?.measureText === 'function' ? borrowed(drawing) : {
    font: '',
    measureText(text: string): TextMetricsLite {
      const size = Number(/(\d*\.?\d+)px/.exec(context.font)?.[1] ?? 12);
      const weight = /\b([1-9]00|bold)\b/.exec(context.font)?.[1];
      let ems = 0;
      for (const ch of text) {
        const code = ch.codePointAt(0)!;
        if (COMBINING.test(ch) || code === 0x200d) continue;
        ems += (ASCII_WIDTHS[code - 32] ?? fallbackCharWidth(code) * 100) / 100;
      }
      return { width: ems * size * (weight === 'bold' || Number(weight) >= 600 ? 1.03 : 1) };
    },
  };
  const restore = setMeasureContext(context as unknown as CanvasRenderingContext2D);
  try {
    return fn();
  } finally {
    restore();
  }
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

/** The width of `text` when nothing can measure it. */
export function estimateWidth(text: string, font: string): number {
  const sizeMatch = /(\d+(?:\.\d+)?)px/.exec(font);
  const size = sizeMatch ? parseFloat(sizeMatch[1]) : 12;
  let ems = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (COMBINING.test(ch) || code === 0x200d) continue;
    ems += fallbackCharWidth(code);
  }
  return ems * size;
}

/** Measured widths by font, then text. One label is measured several times per draw
 * (layout, placement, fitting, diagnostics), and again on every animation frame. */
const widths = new Map<string, Map<string, TextMetricsLite>>();
const MAX_CACHED_TEXTS = 8192;
let cachedTexts = 0;
let cacheOwner: CanvasRenderingContext2D | null = null;
/** The font last assigned to our private context; assigning one re-parses the shorthand. */
let assignedFont: string | null = null;

/**
 * Forget measured widths. Every draw starts here, so a web font that arrived (or
 * was registered) since the last draw is always measured with its real metrics.
 */
export function resetTextMeasurements(): void {
  widths.clear();
  cachedTexts = 0;
  assignedFont = null;
}

/** Measure the advance width of `text` rendered with the given CSS `font`. */
export function measureText(text: string, font: string): TextMetricsLite {
  const ctx = getMeasureCtx();
  if (ctx !== cacheOwner || cachedTexts >= MAX_CACHED_TEXTS) {
    resetTextMeasurements();
    cacheOwner = ctx;
  }
  let byText = widths.get(font);
  if (!byText) widths.set(font, (byText = new Map()));
  const known = byText.get(text);
  if (known) return known;

  let width: number;
  if (!ctx) width = estimateWidth(text, font);
  else {
    // An injected context may be used elsewhere between calls; ours never is.
    if (ctx === injectedCtx || assignedFont !== font) {
      ctx.font = font;
      assignedFont = font;
    }
    width = ctx.measureText(text).width;
  }
  const metrics: TextMetricsLite = { width };
  byText.set(text, metrics);
  cachedTexts++;
  return metrics;
}

/** Distance (em) from each canvas text baseline down to the alphabetic one, in Inter. */
const BASELINE_SHIFTS: Record<string, number> = { top: 0.8, hanging: 0.775, middle: 0.3, alphabetic: 0, ideographic: -0.24, bottom: -0.2 };

/**
 * How far below its anchor text drawn with `baseline` has its alphabetic
 * baseline, for output formats that can only anchor text there.
 */
export function baselineShift(font: string, size: number, baseline: string): number {
  const ctx = baseline === 'alphabetic' ? null : getMeasureCtx();
  if (ctx) {
    const previous = ctx.textBaseline;
    ctx.font = assignedFont = font;
    const ascent = (anchor: string): number => {
      ctx.textBaseline = anchor as CanvasTextBaseline;
      return ctx.measureText('x').actualBoundingBoxAscent;
    };
    const measured = ascent('alphabetic') - ascent(baseline);
    ctx.textBaseline = previous;
    // A context that ignores the baseline measures no difference.
    if (measured) return measured;
  }
  return (BASELINE_SHIFTS[baseline] ?? 0) * size;
}

/** Label sets up to this size are measured in full. */
export const EXACT_WIDEST_LIMIT = 200;
/** Candidates measured from a larger set, picked by estimated width. */
const WIDEST_CANDIDATES = 48;

/** Rough relative width (em) used only to rank labels before measuring the widest few. */
function estimateEms(text: string): number {
  let ems = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0x1100) ems += fallbackCharWidth(code);
    else if (code >= 65 && code <= 90) ems += code === 73 ? 0.3 : code === 77 || code === 87 ? 0.9 : 0.68;
    else if (code === 109 || code === 119) ems += 0.85;
    else if (code === 105 || code === 106 || code === 108 || code === 46 || code === 44 || code === 58 || code === 39 || code === 124) ems += 0.26;
    else if (code === 32 || code === 102 || code === 114 || code === 116 || code === 45 || code === 40 || code === 41) ems += 0.36;
    else ems += 0.58;
  }
  return ems;
}

/**
 * Width of the widest label. Thousands of category labels can never all be
 * shown, so a large set is ranked by estimated width and only the likeliest
 * few are measured.
 */
export function widestText(labels: readonly string[], font: string): number {
  let candidates = labels;
  if (labels.length > EXACT_WIDEST_LIMIT) {
    const top: string[] = [];
    const scores: number[] = [];
    let floor = -1;
    for (const label of labels) {
      const score = estimateEms(label);
      if (top.length >= WIDEST_CANDIDATES && score <= floor) continue;
      let i = top.length;
      while (i > 0 && scores[i - 1] < score) i--;
      top.splice(i, 0, label);
      scores.splice(i, 0, score);
      if (top.length > WIDEST_CANDIDATES) {
        top.pop();
        scores.pop();
      }
      floor = scores[scores.length - 1];
    }
    candidates = top;
  }
  let widest = 0;
  for (const label of candidates) widest = Math.max(widest, measureText(label, font).width);
  return widest;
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
