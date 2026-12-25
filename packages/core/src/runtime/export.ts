/**
 * Getting a chart out: as an SVG document, a PNG image, or its rows as CSV.
 *
 * Pictures are drawn by the static renderer that also runs headless, so they
 * contain everything on screen, including the titles, axes and labels a live
 * chart keeps in HTML, and never a half-finished animation.
 */

import type { Datum, Size } from '../types';
import type { ChartSpec } from '../spec/types';
import type { DashboardSpec } from '../spec/dashboard';
import type { ChartSet } from '../charts/registry';
import { summarizeChart } from '../a11y/describe';
import { createSelectionStore, type SelectionStore } from '../interaction/store';
import { SvgContext } from '../render/svgContext';
import { withTextMeasurement } from '../render/text';
import { computeBackingSize } from '../render/sizing';
import { dataFields } from '../util/profile';
import { renderChartToContext, renderToContext, type HeadlessTarget } from './headless';
import { dashboardHeight, renderDashboardToContextImpl } from './headlessDashboardRenderer';
import type { AnyRenderReport, DashboardRenderReport, RenderReport } from './report';

const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 500;
/** Wide enough for a page to use every column of its grid. */
const PAGE_WIDTH = 1200;

/**
 * The size of a picture when none is asked for: the spec's `dimensions`, else 800×500,
 * or for a dashboard 1200 wide and as tall as its views need.
 */
export function pictureSize(spec: ChartSpec | DashboardSpec | undefined, asked: Partial<Size> = {}): Size {
  const page = spec?.type === 'dashboard' && Array.isArray(spec.views) ? spec : undefined;
  const width = asked.width ?? spec?.dimensions?.width ?? (page ? PAGE_WIDTH : DEFAULT_WIDTH);
  return { width, height: asked.height ?? spec?.dimensions?.height ?? (page ? dashboardHeight(page, width) : DEFAULT_HEIGHT) };
}

/** Options for {@link renderToSVG}. */
export interface SvgOptions {
  /** Width in CSS pixels (default: the spec's `dimensions.width`, else 800, or 1200 for a dashboard). */
  width?: number;
  /** Height in CSS pixels (default: the spec's `dimensions.height`, else 500, or what a dashboard's views need). */
  height?: number;
  /** Prefix for ids in the document. Set it when several SVGs are inlined on one page. */
  idPrefix?: string;
  /** Selections to draw the chart with (filters, highlights). */
  store?: SelectionStore;
  /** The part of the x-axis to show, as numbers or epoch milliseconds. */
  view?: readonly [number, number];
}

export interface SvgResult<R extends AnyRenderReport = RenderReport> {
  /** A standalone SVG document. */
  svg: string;
  /** The same diagnostics as `chart.report()`. */
  report: R;
}

/**
 * Render a chart or dashboard to an SVG document and its report, with no DOM and
 * no canvas. Works in any JavaScript runtime. Text stays text, in the theme's
 * font family; the fonts themselves are not embedded.
 */
export function renderToSVG(spec: DashboardSpec, options?: SvgOptions): SvgResult<DashboardRenderReport>;
export function renderToSVG(spec: ChartSpec, options?: SvgOptions): SvgResult;
export function renderToSVG(spec: ChartSpec | DashboardSpec, options?: SvgOptions): SvgResult<AnyRenderReport>;
export function renderToSVG(spec: ChartSpec | DashboardSpec, options?: SvgOptions): SvgResult<AnyRenderReport> {
  return drawSVG(spec, renderToContext, { ...options, ...pictureSize(spec, options) });
}

/** {@link renderToSVG} for a single chart of one of the given types, which brings nothing else into the bundle. */
export function chartToSVG(spec: ChartSpec, charts: ChartSet, options?: SvgOptions): SvgResult {
  return drawSVG(spec, (target, chart) => renderChartToContext(target, chart, charts), options);
}

/** A page made of the given chart types, as SVG. Without a `height` it is as tall as its views need. */
export function dashboardToSVG(spec: DashboardSpec, charts: ChartSet, options: SvgOptions & { width: number }): SvgResult<DashboardRenderReport> {
  const height = options.height ?? dashboardHeight(spec, options.width);
  return drawSVG(spec, (target, page) => renderDashboardToContextImpl(target, page, charts), { ...options, height });
}

function drawSVG<S extends ChartSpec | DashboardSpec, R extends AnyRenderReport>(
  spec: S,
  draw: (target: HeadlessTarget, spec: S) => R,
  options: SvgOptions = {},
): SvgResult<R> {
  const { dimensions, description } = spec as ChartSpec;
  const width = options.width ?? dimensions?.width ?? DEFAULT_WIDTH;
  const height = options.height ?? dimensions?.height ?? DEFAULT_HEIGHT;
  if (!(width > 0) || !(height > 0)) throw new RangeError('Graphein: SVG width and height must be positive numbers.');
  return withTextMeasurement(() => {
    const context = new SvgContext(width, height, options.idPrefix);
    const marks = context as unknown as CanvasRenderingContext2D;
    const report = draw({ marks, width, height, store: options.store, view: options.view }, spec);
    const title = typeof spec.title === 'string' ? spec.title : spec.title?.text;
    const label = spec.type === 'dashboard' ? 'Dashboard' : summarizeChart(spec).label;
    return { svg: context.toSVG(title, description ?? (report as RenderReport).summary, label), report };
  });
}

/** Options for a live chart's `toPNG()`. */
export interface PngOptions {
  /** Width in CSS pixels (default: the chart's current width). */
  width?: number;
  /** Height in CSS pixels (default: the chart's current height). */
  height?: number;
  /** Pixels per CSS pixel (default 2). */
  scale?: number;
}

/** Encode what `draw` paints on a fresh canvas of this size as a PNG. Needs a DOM. */
export async function drawPNG({ width, height, scale = 2 }: Size & { scale?: number }, draw: (target: HeadlessTarget) => void): Promise<Blob> {
  const backing = computeBackingSize(width, height, scale);
  const canvas = document.createElement('canvas');
  canvas.width = backing.pixelWidth;
  canvas.height = backing.pixelHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Graphein: this browser could not create a canvas to export to.');
  context.scale(backing.dpr, backing.dpr);
  draw({ marks: context, width, height });
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('Graphein: the chart is too large to encode as a PNG.'))), 'image/png');
  });
}

/**
 * What a live chart shows, as something static: its spec, and a copy of its
 * selections. The copy matters: drawing seeds a param's initial value, which must
 * not bring back a selection the reader has cleared.
 */
export function frozenView<S extends ChartSpec | DashboardSpec>(spec: S, store: SelectionStore): { spec: S; store: SelectionStore } {
  return { spec: withoutSeeds(spec), store: createSelectionStore(store.all()) };
}

function withoutSeeds<S extends ChartSpec | DashboardSpec>(spec: S): S {
  const params = spec.params?.map(({ value: _seed, ...param }) => param);
  return {
    ...spec,
    ...(params ? { params } : {}),
    ...(spec.type === 'dashboard' ? { views: spec.views.map((view) => ({ ...view, spec: withoutSeeds(view.spec) })) } : {}),
  };
}

function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text =
    value instanceof Date
      ? Number.isNaN(value.getTime()) ? '' : value.toISOString()
      : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Rows as CSV (RFC 4180) with a header line. Columns default to every field, in
 * the order they first appear; dates are written as ISO 8601.
 */
export function toCSV(rows: readonly Datum[], columns: readonly string[] = dataFields(rows as Datum[])): string {
  const lines = [columns.map(csvCell), ...rows.map((row) => columns.map((column) => csvCell(row[column])))];
  return lines.map((cells) => `${cells.join(',')}\r\n`).join('');
}
