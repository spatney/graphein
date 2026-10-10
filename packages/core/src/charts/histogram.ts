/**
 * Histogram renderer.
 *
 * A custom renderer (it owns its layout): it resolves a {@link HistogramModel},
 * paints the shared axis chrome via the existing `drawAxesUnderlay` /
 * `drawOverlay`, then draws gapless frequency bars across the continuous x-axis.
 */

import type { Surface } from '../render/surface';
import type { Rect, Size } from '../types';
import type { ChartSpec, HistogramSpec } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { InteractionModel } from '../interaction/types';
import { roundedRect } from '../shape';
import { RoughPen } from '../rough';
import { drawAxesUnderlay, drawOverlay } from '../axes';
import { buildHistogramModel, type HistogramModel } from '../runtime/histogram';
import type { RenderContext } from './index';
import { formatValue } from '../format';
import { lerp, lerpRect, mixColor, morphInput, morphKeyed, stashMorphFrame, type MorphPlan } from './morphFrame';

/** A bin's bar as drawn, keyed by bin index so an update can carry it to its new extent. */
interface HistogramBar {
  key: string;
  /** Pixel rect; empty bins keep a zero-height rect on the baseline. */
  rect: Rect;
  color: string;
  /** Fade for bars arriving or leaving mid-morph. */
  alpha: number;
}

function histogramBars(model: HistogramModel): HistogramBar[] {
  return model.bins.map((bin, i) => {
    const left = Math.min(model.xPixel(bin.start), model.xPixel(bin.end));
    const span = Math.abs(model.xPixel(bin.end) - model.xPixel(bin.start));
    // A 1px separator keeps adjacent bars legible once they are wide enough.
    const gap = span > 4 ? 1 : 0;
    const top = model.yPixel(bin.value);
    const rect = { x: left + gap / 2, y: top, width: Math.max(0, span - gap), height: model.yBaseline - top };
    return { key: String(i), rect, color: model.color, alpha: 1 };
  });
}

/** `bar` grown to fraction `k` of its height, out of the baseline. */
function grownBar(bar: HistogramBar, k: number, alpha: number): HistogramBar {
  const { rect } = bar;
  return { ...bar, rect: { ...rect, y: rect.y + rect.height * (1 - k), height: rect.height * k }, alpha };
}

const HISTOGRAM_MORPH: MorphPlan<HistogramBar> = {
  lerp: (a, b, t) => ({
    key: b.key,
    rect: lerpRect(a.rect, b.rect, t),
    color: mixColor(a.color, b.color, t),
    alpha: lerp(a.alpha, b.alpha, t),
  }),
  enter: (b, t) => grownBar(b, t, t),
  exit: (a, t) => grownBar(a, 1 - t, a.alpha * (1 - t)),
};

/** Paint the per-bin frequency bars, edge-to-edge on the continuous x-axis. */
function drawBars(surface: Surface, model: HistogramModel, bars: readonly HistogramBar[]): void {
  if (bars.length === 0) return;
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const pen = model.sketch ? new RoughPen(ctx, model.sketch) : null;

  ctx.save();
  ctx.beginPath();
  ctx.rect(plot.x, plot.y, plot.width, plot.height);
  ctx.clip();

  for (const { rect, color, alpha } of bars) {
    const { x, y: top, width, height } = rect;
    if (width <= 0 || height <= 0) continue;

    surface.evidence?.mark('bar', x, top, width, height, color, alpha, plot);
    if (alpha !== 1) ctx.globalAlpha = alpha;
    if (pen) {
      pen.rect(x, top, width, height, { stroke: color, fill: color });
    } else {
      const r = Math.min(model.cornerRadius, width / 2, height / 2);
      ctx.beginPath();
      roundedRect(ctx, x, top, width, height, [r, r, 0, 0]);
      ctx.fillStyle = color;
      ctx.fill();
    }
    if (alpha !== 1) ctx.globalAlpha = 1;
  }

  ctx.restore();
}

function buildHistogramInteraction(model: HistogramModel, drawn: readonly HistogramBar[]): InteractionModel | null {
  const spec = model.spec;
  const tt = spec.tooltip;
  if (tt === false || (tt && typeof tt === 'object' && tt.show === false)) return null;
  const bars = drawn
    .map(({ rect }, i) => ({ bin: model.bins[i], i, ...rect }))
    .filter((bar) => bar.width > 0 && bar.height > 0);
  if (bars.length === 0) return null;
  const xLabel = spec.encoding.x.title ?? spec.encoding.x.field;
  const yLabel = spec.density ? 'Density' : 'Count';
  return {
    region: model.plot,
    hitTest: (px, py) => {
      if (px < model.plot.x || px > model.plot.x + model.plot.width || py < model.plot.y || py > model.plot.y + model.plot.height)
        return null;
      const bar = bars.find((b) => px >= b.x && px <= b.x + b.width && py >= b.y && py <= model.yBaseline);
      if (!bar) return null;
      return {
        key: `${bar.i}`,
        anchorX: bar.x + bar.width / 2,
        anchorY: bar.y,
        content: {
          title: `${formatValue(bar.bin.start, spec.encoding.x.format)} – ${formatValue(bar.bin.end, spec.encoding.x.format)}`,
          rows: [
            { swatch: model.color, label: yLabel, value: formatValue(bar.bin.value, spec.density ? '.3~f' : undefined) },
            { label: xLabel, value: `${formatValue(bar.bin.count)} rows`, muted: true },
          ],
        },
      };
    },
    pick: (px, py) => {
      const bar = bars.find((b) => px >= b.x && px <= b.x + b.width && py >= b.y && py <= model.yBaseline);
      return bar ? { kind: 'range', field: spec.encoding.x.field, min: bar.bin.start, max: bar.bin.end } : null;
    },
  };
}

export function drawHistogram(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  context?: RenderContext,
): InteractionModel | void {
  surface.evidence?.begin('aggregate');
  const model = buildHistogramModel(spec as HistogramSpec, tokens, size);
  surface.evidence?.data(model.bins.reduce((n, bin) => n + (Number.isFinite(bin.count) ? bin.count : 0), 0), 'aggregate');
  // Update morph: each bin's bar travels from the one on screen at its index
  // (over the final axes); new bins grow out of the baseline, surplus ones sink.
  const bars = histogramBars(model);
  const morph = morphInput<HistogramBar[]>(context);
  const moved = morph ? morphKeyed(morph.from, bars, morph.t, HISTOGRAM_MORPH) : null;
  const frame = moved ? [...moved.exits, ...moved.items] : bars;
  stashMorphFrame(surface, 'histogram', frame);
  drawAxesUnderlay(surface, model.base);
  drawBars(surface, model, frame);
  drawOverlay(surface, model.base);
  return buildHistogramInteraction(model, bars) ?? undefined;
}
