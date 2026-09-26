import type { ChartSpec } from '../spec/types';
import type { Size } from '../types';
import { drawAxesUnderlay } from '../axes';
import { drawAnnotations, drawTrendlines, type CartesianRenderer, type CustomRenderer, type RenderContext } from '../charts';
import type { CanvasLayer } from '../render/canvasLayer';
import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import { animate, type AnimationHandle, type ResolvedEntrance } from '../animation';
import type { CartesianModel } from './cartesian';
import { paintBackground } from './runtimeShared';

/**
 * Cartesian entrance. Two modes: a left-to-right `wipe` with a brief fade
 * (line/area/scatter/box), or `grow` where the renderer re-runs each frame with
 * an `entranceProgress` so bars rise out of the value baseline. Gridlines + axis
 * baselines stay fully drawn throughout; the final frame is pixel-identical to a
 * static draw.
 */
export function runCartesianEntrance(
  surface: Surface,
  model: CartesianModel,
  renderer: CartesianRenderer,
  tokens: ThemeTokens,
  background: string | undefined,
  anim: ResolvedEntrance,
  onDone: () => void,
  mode: 'wipe' | 'grow' = 'wipe',
): AnimationHandle {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const bg = background ?? tokens.color.background;
  const paintFrame = (t: number): void => {
    surface.marks.clear();
    surface.evidence.reset({ width: surface.width, height: surface.height }, model.spec.data?.length ?? 0, bg);
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, surface.width, surface.height);
    ctx.restore();
    drawAxesUnderlay(surface, model);
    if (mode === 'grow') return paintGrowFrame(surface, model, renderer, t);
    if (t <= 0) return;
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.2 + 0.8 * t);
    ctx.beginPath();
    ctx.rect(plot.x, plot.y, plot.width * t, plot.height + 1);
    ctx.clip();
    renderer(surface, model);
    ctx.restore();
    drawTrendlines(surface, model);
    drawAnnotations(surface, model);
  };
  paintFrame(0);
  return animate({ duration: anim.duration, easing: anim.easing, onUpdate: paintFrame,
    onComplete: () => { paintFrame(1); onDone(); } });
}

function paintGrowFrame(surface: Surface, model: CartesianModel, renderer: CartesianRenderer, t: number): void {
  // Marks grow from the baseline; leave the shared model clean afterwards so
  // interaction/report code always sees the fully-drawn state.
  model.entranceProgress = t;
  renderer(surface, model);
  model.entranceProgress = undefined;
  drawTrendlines(surface, model);
  drawAnnotations(surface, model);
}

/**
 * Custom-chart entrance that re-renders the visual each frame with an
 * interpolation progress (0..1) mixed into its RenderContext — the number
 * roll-up (kpi) and arc sweep (pie/gauge). `paint` clears the layers and
 * repaints; the final frame (t=1) is pixel-identical to a static draw.
 *
 * Note we do *not* paint frame 0 synchronously: the caller already rendered the
 * final state, and `animate()` schedules the first frame via rAF (which runs
 * before the browser's first paint, so the roll still starts from ~0 with no
 * flash). This keeps the synchronous DOM — and thus SSR / no-rAF / test reads —
 * showing the final value rather than 0.
 */
function runCustomProgress(
  anim: ResolvedEntrance,
  onDone: () => void,
  paint: (t: number) => void,
): AnimationHandle {
  return animate({ duration: anim.duration, easing: anim.easing, onUpdate: paint,
    onComplete: () => { paint(1); onDone(); } });
}

export function runCustomRendererProgress(
  surface: Surface,
  renderer: CustomRenderer,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  options: {
    anim: ResolvedEntrance;
    onDone: () => void;
    dataLength: number;
    background?: string;
    context: RenderContext;
    progressKey: 'valueProgress' | 'sweepProgress';
    extraContext?: Partial<RenderContext>;
  },
): AnimationHandle {
  return runCustomProgress(options.anim, options.onDone, (t) => {
    surface.overlay.replaceChildren();
    surface.marks.clear();
    surface.labels.clear();
    surface.evidence.reset(size, options.dataLength, options.background ?? tokens.color.background);
    paintBackground(surface, tokens, options.background);
    renderer(surface, spec, tokens, size, { ...options.context, ...options.extraContext, [options.progressKey]: t });
  });
}

/**
 * Custom-chart entrance: a compositor-friendly opacity + slight upward rise of
 * the whole surface. Used for charts whose content is already fully painted
 * (pie/heatmap canvas, kpi/table/matrix DOM), so re-running the renderer per
 * frame isn't needed.
 */
export function runFadeEntrance(surface: Surface, anim: ResolvedEntrance, onDone: () => void): AnimationHandle {
  const apply = (t: number): void => {
    surface.root.style.opacity = String(t);
    const dy = (1 - t) * 8;
    surface.root.style.transform = dy > 0.02 ? `translateY(${dy.toFixed(2)}px)` : '';
  };
  apply(0);
  return animate({ duration: anim.duration, easing: anim.easing, onUpdate: apply,
    onComplete: () => { surface.root.style.opacity = ''; surface.root.style.transform = ''; onDone(); } });
}

/**
 * Copy a canvas layer's current backing store into a detached canvas so it can
 * be composited later (used to cross-fade the previous frame on update()).
 */
export function snapshotLayer(layer: CanvasLayer): HTMLCanvasElement {
  const off = document.createElement('canvas');
  off.width = layer.canvas.width;
  off.height = layer.canvas.height;
  if (off.width > 0 && off.height > 0) off.getContext('2d')?.drawImage(layer.canvas, 0, 0);
  return off;
}

/**
 * Update transition: cross-fade the marks layer from the previous frame to the
 * freshly drawn one. The new frame is already live on the canvas when this runs,
 * so we snapshot it and composite `new` under `old` with `old` fading out. The
 * final frame is pixel-identical to the static (instant) draw.
 */
export function runUpdateCrossfade(surface: Surface, before: HTMLCanvasElement, anim: ResolvedEntrance): AnimationHandle {
  const after = snapshotLayer(surface.marks);
  const ctx = surface.marks.ctx;
  const w = surface.marks.width;
  const h = surface.marks.height;
  const paint = (t: number): void => {
    surface.marks.clear();
    ctx.save();
    ctx.globalAlpha = 1;
    ctx.drawImage(after, 0, 0, w, h);
    if (t < 1) {
      ctx.globalAlpha = 1 - t;
      ctx.drawImage(before, 0, 0, w, h);
    }
    ctx.restore();
  };
  paint(0);
  return animate({ duration: anim.duration, easing: anim.easing, onUpdate: paint, onComplete: () => paint(1) });
}
