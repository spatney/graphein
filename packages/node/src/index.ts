/**
 * `@graphein/node` — headless Graphein rendering for Node.
 *
 * Render any canvas-backed {@link ChartSpec} to a PNG buffer **and** its
 * {@link RenderReport} with no browser and no JSDOM, so the whole
 * generate → validate → render → critique loop can run server-side (CI, agents,
 * email/PDF report assets). It wires `graphein`'s dependency-free
 * `renderToContext` to `@napi-rs/canvas`; the core engine stays zero-dependency.
 *
 * ```ts
 * import { renderChart } from '@graphein/node';
 * const { png, report } = renderChart(spec, { width: 900, height: 480, dpr: 2 });
 * if (!report.ok) console.warn(report.diagnostics);
 * await fs.writeFile('chart.png', png);
 * ```
 *
 * Every chart type rasterizes — kpi/table/matrix/slicers/dashboard render a
 * static canvas snapshot, so the whole catalog can be validated server-side.
 */

import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import {
  draft,
  renderToSVG as renderSpecToSVG,
  type AnySpec, type ChartSpec, type DashboardSpec, type DraftResult,
  type AnyRenderReport, type DashboardRenderReport, type QualityOptions, type QualityResult, type RenderReport, type SvgResult,
  type ValidationError,
} from 'graphein';
import {
  computeBackingSize,
  parseColor,
  pictureSize,
  renderDashboardToContext,
  renderToContext,
  rgbaToCss,
  setMeasureContext,
} from 'graphein/internal';
import { glyphFonts, type GlyphFonts } from './glyphs';

/** A font file to register before rendering, improving text fidelity. */
export interface FontFace {
  /** Absolute path to a `.ttf` / `.otf` / `.woff` file. */
  path: string;
  /**
   * The family name to register the font under. Match this to the family your
   * theme uses (Graphein's default is `Inter`) so text renders in that face.
   */
  family: string;
}

/** Options for {@link renderChart} / {@link renderToPNG}. */
export interface RenderImageOptions {
  /** Logical width in CSS pixels. Defaults to the spec's `dimensions.width`, else `800`, or `1200` for a dashboard. */
  width?: number;
  /** Logical height in CSS pixels. Defaults to the spec's `dimensions.height`, else `500`, or what a dashboard's views need. */
  height?: number;
  /**
   * Device pixel ratio. The PNG is rasterized at `width * dpr × height * dpr`
   * for crisp output. Default `2`.
   */
  dpr?: number;
  /** Extra fonts to register before rendering. */
  fonts?: FontFace[];
  /** Opt in to core's presentation-default loop (at most three whole-visual render attempts). */
  quality?: boolean | QualityOptions;
}

/** Registration evidence for a caller-supplied font; failure is non-fatal. */
export interface FontRegistration {
  path: string;
  family: string;
  registered: boolean;
  message?: string;
}

/** The result of a headless render: the PNG bytes plus the render report. */
export interface NodeRenderResult<R extends AnyRenderReport = RenderReport> {
  /** PNG-encoded image bytes. */
  png: Buffer;
  /**
   * The same machine-readable diagnostics as `instance.report()` in the
   * browser — `ok`, mark/series/color counts, and any clipping / overlap /
   * contrast warnings. Lets an agent critique the chart with no vision model.
   */
  report: R;
  /** Pixel width of the PNG (`width * dpr`, rounded). */
  width: number;
  /** Pixel height of the PNG (`height * dpr`, rounded). */
  height: number;
  /** Effective spec corresponding to the final PNG and report. Input data is never transformed by quality mode. */
  spec: AnySpec;
  /** Core quality-loop evidence, present only when opted in. */
  quality?: QualityResult;
  /** Validation advisories retained when quality mode validates the spec; absent on the direct default path. */
  warnings?: ValidationError[];
  /** Outcome of each explicitly requested font registration. */
  fontRegistrations: FontRegistration[];
}

/** Opt-in validation/rendering failed, so no potentially mismatched PNG was encoded. */
export class NodeRenderError extends Error {
  constructor(readonly result: DraftResult) {
    super((result.renderError ?? result.errors.map((e) => `${e.path}: ${e.message}`).join('; ')) ||
      'Graphein: no final render report is available.');
    this.name = 'NodeRenderError';
  }
}

const DEFAULT_DPR = 2;

/** Hard bounds that keep headless renders from creating invalid or enormous canvases. */
export const RENDER_LIMITS = Object.freeze({
  minWidth: 1,
  maxWidth: 8192,
  minHeight: 1,
  maxHeight: 8192,
  minDpr: 0.25,
  maxDpr: 4,
  maxPixels: 67_108_864,
});

export interface ResolvedRenderImageOptions {
  /** Logical width in CSS pixels. */
  width: number;
  /** Logical height in CSS pixels. */
  height: number;
  /** Device pixel ratio. */
  dpr: number;
  /** Rounded raster width in physical pixels. */
  pixelWidth: number;
  /** Rounded raster height in physical pixels. */
  pixelHeight: number;
}

function assertFiniteInRange(name: string, value: number, min: number, max: number, unit: string): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`Graphein render option "${name}" must be a finite number between ${min} and ${max}${unit ? ` ${unit}` : ''}.`);
  }
}

/** Validate and resolve render sizing options before allocating a canvas; `spec` supplies the size they omit. */
export function validateRenderImageOptions(options: RenderImageOptions = {}, spec?: AnySpec): ResolvedRenderImageOptions {
  const size = pictureSize(spec, options);
  const { width } = size;
  const dpr = options.dpr ?? DEFAULT_DPR;
  assertFiniteInRange('width', width, RENDER_LIMITS.minWidth, RENDER_LIMITS.maxWidth, 'CSS pixels');
  // A long page is cut off at the largest image rather than refused.
  const tallest = Math.floor(Math.min(RENDER_LIMITS.maxHeight, RENDER_LIMITS.maxPixels / (width * dpr * dpr)));
  const height = (options.height ?? spec?.dimensions?.height) === undefined ? Math.min(size.height, tallest) : size.height;
  assertFiniteInRange('height', height, RENDER_LIMITS.minHeight, RENDER_LIMITS.maxHeight, 'CSS pixels');
  assertFiniteInRange('dpr', dpr, RENDER_LIMITS.minDpr, RENDER_LIMITS.maxDpr, '');
  const pixelWidth = Math.round(width * dpr);
  const pixelHeight = Math.round(height * dpr);
  const pixels = pixelWidth * pixelHeight;
  if (!Number.isSafeInteger(pixels) || pixels > RENDER_LIMITS.maxPixels) {
    throw new RangeError(
      `Graphein render size ${pixelWidth}×${pixelHeight} (${pixels.toLocaleString('en-US')} pixels) exceeds the ${RENDER_LIMITS.maxPixels.toLocaleString('en-US')}-pixel cap. Reduce width, height, or dpr.`,
    );
  }
  return { width, height, dpr, pixelWidth, pixelHeight };
}

/** Colours the native canvas does not (always) parse; it ignores them and keeps the previous paint. */
const MODERN_COLOR = /^\s*(?:ok(?:lch|lab)|hsla?)\(/i;

/** Make a context accept every colour syntax Graphein validates and browsers draw. */
function acceptModernColors(ctx: SKRSContext2D): SKRSContext2D {
  for (const property of ['fillStyle', 'strokeStyle', 'shadowColor'] as const) {
    const native = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(ctx), property);
    if (!native?.get || !native.set) continue;
    const { get, set } = native;
    Object.defineProperty(ctx, property, {
      configurable: true,
      get: () => get.call(ctx),
      set: (value: unknown) => {
        const color = typeof value === 'string' && MODERN_COLOR.test(value) ? parseColor(value) : null;
        set.call(ctx, color ? rgbaToCss(color) : value);
      },
    });
  }
  return ctx;
}

function registerFonts(fonts: FontFace[] | undefined): FontRegistration[] {
  return (fonts ?? []).map((f) => {
    try {
      const registered = !!GlobalFonts.registerFromPath(f.path, f.family);
      return { ...f, registered, ...(registered ? {} : { message: 'Font registration returned no font.' }) };
    } catch (error) {
      return { ...f, registered: false, message: error instanceof Error ? error.message : String(error) };
    }
  });
}

const registeredFamilies = (fonts: readonly FontRegistration[]): string[] => fonts.filter((font) => font.registered).map((font) => font.family);

function withFontFindings<R extends AnyRenderReport>(report: R, fonts: FontRegistration[], glyphs: GlyphFonts): R {
  const failed = fonts.filter((f) => !f.registered);
  const missing = glyphs.findings();
  if (!failed.length && !missing.length) return report;
  return {
    ...report,
    ok: false,
    diagnostics: [
      ...report.diagnostics.filter((d) => d.severity === 'error'),
      ...failed.map((f) => ({
        code: 'font-fallback', severity: 'warning' as const,
        message: `Could not register "${f.family}"; text may use an available fallback font.`,
        details: { family: f.family, path: f.path, reason: f.message },
        hint: 'Supply a readable font file and register it under the family used by the theme.',
      })),
      ...missing,
      ...report.diagnostics.filter((d) => d.severity !== 'error'),
    ],
  };
}

/**
 * Render `spec` to a PNG buffer and its {@link RenderReport}, entirely in Node.
 *
 * Supports the entire catalog: line, area, bar, scatter, box, pie, heatmap,
 * sankey, choropleth, combo, histogram, funnel, and the formerly DOM-only kpi,
 * table, matrix, slicers and dashboard (painted as a static canvas snapshot).
 */
export function renderChart(spec: DashboardSpec, options?: RenderImageOptions): NodeRenderResult<DashboardRenderReport>;
export function renderChart(spec: ChartSpec, options?: RenderImageOptions): NodeRenderResult;
export function renderChart(spec: AnySpec, options?: RenderImageOptions): NodeRenderResult<AnyRenderReport>;
export function renderChart(spec: AnySpec, options: RenderImageOptions = {}): NodeRenderResult<AnyRenderReport> {
  const { width, height, dpr } = validateRenderImageOptions(options, spec);

  const fontRegistrations = registerFonts(options.fonts);

  const backing = computeBackingSize(width, height, dpr);
  const pxW = backing.pixelWidth;
  const pxH = backing.pixelHeight;

  const glyphs = glyphFonts(spec, registeredFamilies(fontRegistrations));
  const canvas = createCanvas(pxW, pxH);
  const ctx = glyphs.apply(acceptModernColors(canvas.getContext('2d')));
  ctx.scale(backing.dpr, backing.dpr);

  // A dedicated 1×1 context for text measurement so layout uses real font
  // metrics (not the SSR heuristic) without mutating the drawing context.
  const measureCtx = glyphs.apply(createCanvas(1, 1).getContext('2d'));

  // The interaction layer is unused on the static path; give it its own canvas
  // so a stray hover-layer paint can never land on the marks canvas.
  const interactionCtx = createCanvas(pxW, pxH).getContext('2d');
  interactionCtx.scale(backing.dpr, backing.dpr);

  const restoreMeasureContext = setMeasureContext(measureCtx as unknown as CanvasRenderingContext2D);
  let report: AnyRenderReport;
  let effectiveSpec = spec;
  let quality: QualityResult | undefined;
  let warnings: ValidationError[] | undefined;
  try {
    const target = {
      marks: ctx as unknown as CanvasRenderingContext2D,
      interaction: interactionCtx as unknown as CanvasRenderingContext2D,
      width,
      height,
      backingStore: {
        requestedDpr: backing.requestedDpr,
        effectiveDpr: backing.dpr,
        pixelWidth: backing.pixelWidth,
        pixelHeight: backing.pixelHeight,
        clamped: backing.clamped,
      },
    };
    if (options.quality) {
      const selected = draft(spec, { target, repair: false, quality: options.quality });
      if (!selected.report) throw new NodeRenderError(selected);
      report = selected.report;
      effectiveSpec = selected.spec as AnySpec;
      quality = selected.quality;
      warnings = selected.warnings;
    } else {
      report = spec.type === 'dashboard'
        ? renderDashboardToContext(target, spec)
        : renderToContext(target, spec);
    }
  } finally {
    restoreMeasureContext();
  }

  if (quality) {
    for (const iteration of quality.iterations) {
      if (iteration.report) iteration.report = withFontFindings(iteration.report, fontRegistrations, glyphs);
    }
    report = quality.iterations.find((i) => i.pass === quality.selectedPass)?.report ?? report;
    if (!report.ok && quality.stopReason === 'satisfied') quality.stopReason = 'no-actions';
  } else {
    report = withFontFindings(report, fontRegistrations, glyphs);
  }
  return {
    png: canvas.toBuffer('image/png'), report, spec: effectiveSpec, quality,
    ...(warnings ? { warnings } : {}),
    fontRegistrations, width: pxW, height: pxH,
  };
}

/**
 * Convenience wrapper around {@link renderChart} that returns only the PNG bytes.
 */
export function renderToPNG(spec: AnySpec, options?: RenderImageOptions): Buffer {
  return renderChart(spec, options).png;
}

/** Options for {@link renderToSVG}. */
export interface RenderSvgOptions extends Pick<RenderImageOptions, 'width' | 'height' | 'fonts'> {
  /** Prefix for ids in the document. Set it when several SVGs are inlined on one page. */
  idPrefix?: string;
}

/**
 * Render `spec` to an SVG document and its report. Core's `renderToSVG` needs no
 * canvas at all; this one measures text with the real fonts, so layouts match the
 * PNG exactly.
 */
export function renderToSVG(spec: AnySpec, options: RenderSvgOptions = {}): SvgResult<AnyRenderReport> {
  const { width, height } = validateRenderImageOptions(options, spec);
  const fontRegistrations = registerFonts(options.fonts);
  const glyphs = glyphFonts(spec, registeredFamilies(fontRegistrations));
  const restore = setMeasureContext(glyphs.apply(createCanvas(1, 1).getContext('2d')) as unknown as CanvasRenderingContext2D);
  try {
    const { svg, report } = renderSpecToSVG(spec, { width, height, idPrefix: options.idPrefix });
    return { svg, report: withFontFindings(report, fontRegistrations, glyphs) };
  } finally {
    restore();
  }
}

/** Re-exported so callers can register fonts globally without a second dep. */
export { GlobalFonts };
export type {
  AnySpec, ChartSpec, DashboardSpec, QualityOptions, QualityResult,
  AnyRenderReport, DashboardRenderReport, RenderReport,
  ValidationError,
} from 'graphein';

export const VERSION = '0.23.0';
