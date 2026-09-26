import type { Datum, Rect } from '../../types';
import type { Annotation, ChartSpec } from '../../spec/types';
import type { ThemeTokens } from '../../theme';
import { accessor, extentOf, toNumber } from '../../util/data';
import { measureText, fontString } from '../../render/text';
import type { LabelRecord } from '../../render/labelLedger';
import { autoInsightAnnotations } from '../../analyze/autoInsights';
import type { CartesianModel } from '../cartesian';
import { DEFAULT_POINT_MARKER_RADIUS, MAX_READABLE_CATEGORIES } from './constants';
import type { RenderDiagnostic } from './types';
import { round } from './utils';

export function seriesCountOf(spec: ChartSpec, data: Datum[]): number {
  const enc = (spec as { encoding?: Record<string, { field?: string } | undefined> }).encoding;
  const field = enc?.series?.field ?? enc?.color?.field;
  if (!field || data.length === 0) return 1;
  const read = accessor(field);
  const seen = new Set<string>();
  for (const d of data) seen.add(String(read(d)));
  return Math.max(seen.size, 1);
}

/** A y domain that spans (almost) nothing collapses every mark onto one line. */
export function checkDegenerateAxis(model: CartesianModel, add: (d: RenderDiagnostic) => void): void {
  const dom = model.y.scale.domain;
  const [lo, hi] = [dom[0], dom[dom.length - 1]];
  if (Number.isFinite(lo) && Number.isFinite(hi) && lo === hi) {
    add({
      code: 'degenerate-axis',
      severity: 'warning',
      axis: 'y',
      message: `The y values are all equal (${lo}); every mark lands on a single flat line. A bar/area baseline or a constant series is usually the cause.`,
      details: { value: lo },
    });
  }
  if (model.yTicks.length < 2 && model.series.some((s) => s.rows.length > 0)) {
    add({
      code: 'degenerate-axis',
      severity: 'info',
      axis: 'y',
      message: 'The y-axis resolved to fewer than two ticks — the scale may be too narrow to read.',
      details: { ticks: model.yTicks.length },
    });
  }
}

/** Data whose y-extent falls outside the y scale's range is clipped at the plot edge. */
export function checkClippedMarks(model: CartesianModel, spec: ChartSpec, add: (d: RenderDiagnostic) => void): void {
  const field = model.y.field;
  if (!field) return;
  const read = accessor(field);
  const values: number[] = [];
  for (const s of model.series) {
    for (const row of s.rows) {
      const v = toNumber(read(row));
      if (Number.isFinite(v)) values.push(v);
    }
  }
  if (values.length === 0) return;
  const ex = extentOf(values);
  if (!ex) return;
  const [lo, hi] = ex;
  const top = model.plot.y;
  const bottom = model.plot.y + model.plot.height;
  const pHi = model.y.pixel(hi); // largest value → topmost pixel
  const pLo = model.y.pixel(lo); // smallest value → bottommost pixel
  const EPS = 0.75;
  const clipped =
    model.orientation === 'horizontal'
      ? pLo < model.plot.x - EPS || pHi > model.plot.x + model.plot.width + EPS
      : pHi < top - EPS || pLo > bottom + EPS;
  if (clipped) {
    add({
      code: 'marks-clipped',
      severity: 'warning',
      axis: 'y',
      message: `Some data falls outside the y-axis range [${round(Math.min(lo, hi))}, ${round(Math.max(lo, hi))}] and is clipped at the plot edge — widen the y domain or drop the manual scale.`,
      details: { dataMin: round(lo), dataMax: round(hi) },
      ...(manualYDomainFix(spec) ?? {
        hint: 'Drop the manual y scale domain or set a y scale domain/zero option that includes every data value.',
      }),
    });
  }
}

/** Point annotation halos/labels that still exceed the plot after automatic scale insets. */
export function checkAnnotationOverflow(
  model: CartesianModel,
  spec: ChartSpec,
  tokens: ThemeTokens,
  add: (d: RenderDiagnostic) => void,
): void {
  if (model.orientation === 'horizontal') return;
  const explicit = (spec as { annotations?: Annotation[] }).annotations;
  const points: Annotation[] = Array.isArray(explicit) ? explicit.filter((a) => a.type === 'point') : [];
  for (const a of autoInsightAnnotations(spec)) points.push(a);
  if (points.length === 0) return;

  const { plot } = model;
  const fontSize = tokens.font.size.small;
  const font = fontString(fontSize, tokens.font.family, tokens.font.weight.medium);
  const EPS = 0.75;
  const sides = new Set<string>();
  const artifacts = new Set<string>();
  let clippedAnnotations = 0;
  let clippedArtifacts = 0;

  for (const ann of points) {
    const cat = model.x.pixel(ann.x);
    const val = model.y.pixel(ann.y);
    if (cat == null || val == null || !Number.isFinite(cat) || !Number.isFinite(val)) continue;
    const { x: px, y: py } = model.project(cat, val);
    const r = ann.markerRadius ?? DEFAULT_POINT_MARKER_RADIUS;
    const halo = r + 1.6;
    const markerSides = overflowSides(px - halo, py - halo, px + halo, py + halo, plot, EPS);
    let annClipped = false;
    if (markerSides.length) {
      clippedArtifacts++;
      annClipped = true;
      artifacts.add('marker');
      markerSides.forEach((s) => sides.add(s));
    }

    if (!ann.label) continue;
    const gap = r + 4;
    const width = measureText(ann.label, font).width + 6;
    const aboveTop = py - gap - fontSize;
    const top = aboveTop < plot.y ? py + gap : aboveTop;
    const labelSides = overflowSides(px - width / 2, top, px + width / 2, top + fontSize, plot, EPS);
    if (labelSides.length) {
      clippedArtifacts++;
      annClipped = true;
      artifacts.add('label');
      labelSides.forEach((s) => sides.add(s));
    }
    if (annClipped) clippedAnnotations++;
  }

  if (clippedAnnotations > 0) {
    const artifactList = [...artifacts].join(' and ');
    const sideList = [...sides].join(', ');
    add({
      code: 'annotation-clipped',
      severity: 'warning',
      message: `${clippedAnnotations} point annotation ${artifactList} overflow${clippedAnnotations === 1 ? 's' : ''} the plot (${sideList}); the chart is too small to fit its annotation labels.`,
      details: { clipped: clippedAnnotations, clippedArtifacts, artifacts: [...artifacts], sides: [...sides] },
      hint: 'Enlarge the chart, shorten annotation labels, or remove labels/insights that cannot fit.',
    });
  }
}

function overflowSides(
  left: number,
  top: number,
  right: number,
  bottom: number,
  plot: Rect,
  eps: number,
): string[] {
  const sides: string[] = [];
  if (left < plot.x - eps) sides.push('left');
  if (right > plot.x + plot.width + eps) sides.push('right');
  if (top < plot.y - eps) sides.push('top');
  if (bottom > plot.y + plot.height + eps) sides.push('bottom');
  return sides;
}

/**
 * How many category labels actually reached the canvas.
 *
 * The renderer thins colliding tick labels before painting, so the drawn set
 * never overlaps — but on a categorical axis a dropped label means a category
 * the reader simply cannot identify. Report that directly rather than inferring
 * collisions from the untinned tick list.
 *
 * Only band (categorical) scales are checked: thinning a time or linear axis is
 * normal and expected, not a defect.
 */
export function checkAxisLabelDensity(
  model: CartesianModel,
  spec: ChartSpec,
  labels: LabelRecord[],
  add: (d: RenderDiagnostic) => void,
): void {
  if (!axisLabelsEnabled(spec, 'x')) return;
  if (model.x.kind !== 'band') return;
  const total = model.xTicks.length;
  if (total < 2) return;
  const drawn = labels.filter((l) => l.role === 'axis-label' && l.axis === 'x').length;
  if (drawn >= total) return;
  add({
    code: 'axis-label-overlap',
    severity: 'warning',
    axis: 'x',
    message: `Only ${drawn} of ${total} category labels fit on the x-axis; the rest were dropped so the remaining ones stay readable. Widen the chart, reduce categories, or aggregate the long tail.`,
    details: { drawn, total },
    ...(xLabelAngleFix(spec) ?? {
      hint: 'Rotate x-axis labels, facet the chart, widen it, or aggregate the long tail.',
    }),
  });
}

/** Adjacent x category labels that don't fit their slot collide / overlap. */
export function checkAxisLabelOverlap(
  model: CartesianModel,
  spec: ChartSpec,
  tokens: ThemeTokens,
  add: (d: RenderDiagnostic) => void,
): void {
  if (!axisLabelsEnabled(spec, 'x')) return;
  const ticks = model.xTicks;
  if (ticks.length < 2) return;
  const horizontal = model.orientation === 'horizontal';
  // Rotated x labels lean diagonally and don't collide — every category shows.
  if (!horizontal && model.frame.xLabelAngle > 0) return;
  const font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  const GAP = 4; // minimum breathing room between labels
  let collisions = 0;
  for (let i = 1; i < ticks.length; i++) {
    const prev = ticks[i - 1];
    const cur = ticks[i];
    const spacing = Math.abs(cur.pos - prev.pos);
    const half = horizontal
      ? tokens.font.size.small
      : (measureText(prev.label, font).width + measureText(cur.label, font).width) / 2;
    if (half + GAP > spacing) collisions++;
  }
  if (collisions > 0) {
    add({
      code: 'axis-label-overlap',
      severity: 'warning',
      axis: 'x',
      message: `${collisions} adjacent x-axis label${collisions === 1 ? '' : 's'} overlap — there isn't room to show all ${ticks.length} categories. Reduce categories, widen the chart, or aggregate the long tail.`,
      details: { collisions, ticks: ticks.length },
      ...(xLabelAngleFix(spec) ?? {
        hint: 'Rotate x-axis labels, facet the chart, widen it, or aggregate the long tail.',
      }),
    });
  }
}

/** A vertical legend truncated to fit its gutter hides some series. */
export function checkLegendOverflow(model: CartesianModel, spec: ChartSpec, add: (d: RenderDiagnostic) => void): void {
  if (spec.legend === false || (typeof spec.legend === 'object' && spec.legend.show === false)) return;
  const shown = model.frame.legendItems?.length;
  if (shown === undefined) return;
  const total = model.series.length;
  if (shown < total) {
    add({
      code: 'legend-overflow',
      severity: 'warning',
      message: `The legend shows only ${shown} of ${total} series — the rest were clipped to fit. Move the legend to the top/bottom or give the chart more height.`,
      details: { shown, total },
      ...(legendPositionFix(spec) ?? {
        hint: 'Move the legend to top/bottom, increase chart height, filter series, or facet the chart.',
      }),
    });
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date);
}

function axisLabelsEnabled(spec: ChartSpec, axis: 'x' | 'y'): boolean {
  const config = (spec as { axes?: { x?: { show?: boolean; labels?: boolean }; y?: { show?: boolean; labels?: boolean } } }).axes?.[axis];
  return config?.show !== false && config?.labels !== false;
}

export function checkCategoryCount(model: CartesianModel, add: (d: RenderDiagnostic) => void): void {
  if (model.x.kind !== 'band') return;
  const categories = model.xTicks.length;
  if (categories <= MAX_READABLE_CATEGORIES) return;
  add({
    code: 'too-many-categories',
    severity: 'info',
    axis: 'x',
    message: `${categories} categories share one axis — beyond ~${MAX_READABLE_CATEGORIES} the bands get too thin to compare individually.`,
    details: { categories, max: MAX_READABLE_CATEGORIES },
    hint: 'Aggregate the long tail into an "Other" bucket, filter to a top-N, or use a treemap.',
  });
}

/**
 * A bar chart whose value axis is explicitly cut above zero exaggerates the
 * differences between bars, because bar length no longer encodes magnitude.
 */
export function checkTruncatedBaseline(
  model: CartesianModel,
  spec: ChartSpec,
  add: (d: RenderDiagnostic) => void,
): void {
  if (spec.type !== 'bar') return;
  const enc = (spec as unknown as { encoding?: unknown }).encoding;
  const y = isRecord(enc) ? enc.y : undefined;
  const scale = isRecord(y) ? y.scale : undefined;
  const domain = isRecord(scale) ? scale.domain : undefined;
  if (!Array.isArray(domain) || typeof domain[0] !== 'number' || domain[0] <= 0) return;
  add({
    code: 'truncated-baseline',
    severity: 'warning',
    axis: 'y',
    message: `The bar value axis starts at ${domain[0]} rather than 0, so bar lengths no longer encode magnitude and small differences look large.`,
    details: { start: domain[0] },
    fix: [{ op: 'remove', path: '/encoding/y/scale/domain' }],
  });
}

function xLabelAngleFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const axes = (spec as { axes?: unknown }).axes;
  if (axes === undefined) return { fix: [{ op: 'add', path: '/axes', value: { x: { labelAngle: 45 } } }] };
  if (!isRecord(axes)) return undefined;
  const x = axes.x;
  if (x === undefined) return { fix: [{ op: 'add', path: '/axes/x', value: { labelAngle: 45 } }] };
  if (!isRecord(x)) return undefined;
  const op = Object.prototype.hasOwnProperty.call(x, 'labelAngle') ? 'replace' : 'add';
  return { fix: [{ op, path: '/axes/x/labelAngle', value: 45 }] };
}

function legendPositionFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const legend = (spec as { legend?: unknown }).legend;
  if (legend === false) return undefined;
  if (legend === undefined || legend === true) {
    return { fix: [{ op: legend === undefined ? 'add' : 'replace', path: '/legend', value: { position: 'bottom' } }] };
  }
  if (!isRecord(legend)) return undefined;
  const current = legend.position;
  if (current === 'bottom' || current === 'top') return undefined;
  const op = Object.prototype.hasOwnProperty.call(legend, 'position') ? 'replace' : 'add';
  return { fix: [{ op, path: '/legend/position', value: 'bottom' }] };
}

export function tooManyColorsRepair(spec: ChartSpec): Pick<RenderDiagnostic, 'fix' | 'hint'> {
  const palette = (spec as { palette?: unknown }).palette;
  const hint = 'Switch to the colorblind palette, facet the chart, filter series, or group the long tail.';
  if (Array.isArray(palette) || palette === 'colorblind') return { hint };
  return { fix: [{ op: palette === undefined ? 'add' : 'replace', path: '/palette', value: 'colorblind' }], hint };
}

function manualYDomainFix(spec: ChartSpec): Pick<RenderDiagnostic, 'fix'> | undefined {
  const enc = (spec as { encoding?: unknown }).encoding;
  if (!isRecord(enc)) return undefined;
  const y = enc.y;
  if (!isRecord(y)) return undefined;
  const scale = y.scale;
  if (!isRecord(scale) || !Object.prototype.hasOwnProperty.call(scale, 'domain')) return undefined;
  return { fix: [{ op: 'remove', path: '/encoding/y/scale/domain' }] };
}
