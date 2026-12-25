import type { ChartSpec, CurveType } from '../spec/types';
import type { Size } from '../types';
import { drawAxesUnderlay } from '../axes';
import type { CartesianRenderer, CustomRenderer, RenderContext } from '../charts';
import { drawCartesianText, paintCartesianPlot, paintCartesianReferences } from './cartesianFrame';
import { paintGeometry, transientSurface } from '../charts/geometry';
import type { CanvasLayer } from '../render/canvasLayer';
import { CHROME_IN_FLIGHT, fadeChrome, revealAt, setChromeEntrance, setChromeMorph, type ChromeSnapshot } from '../render/chromeMotion';
import { ANNOTATION_LABELS } from '../charts/annotations';
import { DATA_LABELS } from '../charts/dataLabels';
import { TREND_LABELS } from '../charts/trendline';
import { drawUncertaintyBands } from '../charts/uncertainty';
import { PathSampler } from '../render/pathSample';
import type { Surface } from '../render/surface';
import { line } from '../shape';
import type { ThemeTokens } from '../theme';
import { withAlpha } from '../color';
import { animate, linear, type AnimationHandle, type ResolvedEntrance } from '../animation';
import { resolveCurve, type CartesianModel } from './cartesian';
import type { GeometryMorph } from './morph';
import { paintBackground } from './runtimeShared';

/** Label stashes an entrance fades in place (their DOM is drawn once, then faded). */
const LATE_LABEL_STASHES = [DATA_LABELS, ANNOTATION_LABELS, TREND_LABELS];

/** Fraction of a staggered entrance spread across marks as a wave. */
const ENTRANCE_STAGGER = 0.4;
/** Staggered entrances run a little longer so each mark keeps a full ease. */
const STAGGER_STRETCH = 1.35;

/**
 * Cartesian entrance. Two modes:
 * - `wipe`: a left-to-right reveal. Lines and areas draw on at full strength
 *   with a glowing head riding each series' leading edge; other charts (box)
 *   reveal with a brief fade.
 * - `grow`: the renderer re-runs each frame with an `entranceProgress`, so bars
 *   rise out of the value baseline and scatter points pop in — staggered as a
 *   left-to-right wave, each mark easing on its own schedule.
 * Gridlines + axis baselines stay fully drawn throughout. Reference lines,
 * bands and trendlines draw in once the marks have mostly arrived, and their
 * labels (`lateLabels`) fade in last. The final frame is pixel-identical to a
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
  lateLabels: readonly HTMLElement[] = [],
): AnimationHandle {
  const ctx = surface.marks.ctx;
  const { plot } = model;
  const bg = background ?? tokens.color.background;
  const drawOn = model.spec.type === 'line' || model.spec.type === 'area';
  const staggered = mode === 'grow' && staggerable(model);
  // Chrome timing only moves forward and finishes with the entrance, so an
  // overshooting easing (backOut, elasticOut) can't flicker reference lines or labels.
  let shown = 0;
  const paintFrame = (t: number, done = false): void => {
    shown = done ? 1 : Math.min(CHROME_IN_FLIGHT, Math.max(shown, t));
    setChromeEntrance(surface, done ? null : shown);
    const labelReveal = done ? 1 : revealAt(shown, 0.78, 1);
    for (const el of lateLabels) el.style.opacity = done ? '' : String(labelReveal);
    // The late labels fade in place; an update that interrupts captures them as shown.
    for (const name of LATE_LABEL_STASHES) fadeChrome(surface, name, labelReveal);
    surface.marks.clear();
    surface.evidence.reset({ width: surface.width, height: surface.height }, model.spec.data?.length ?? 0, bg);
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, surface.width, surface.height);
    ctx.restore();
    if (mode === 'grow') return paintGrowFrame(surface, model, renderer, t, staggered ? anim.easing : undefined);
    drawAxesUnderlay(surface, model);
    if (t <= 0) return;
    ctx.save();
    ctx.globalAlpha = drawOn ? 1 : Math.min(1, 0.2 + 0.8 * t);
    if (!done) {
      ctx.beginPath();
      ctx.rect(plot.x, plot.y, plot.width * t, plot.height + 1);
      ctx.clip();
    }
    // A wipe uncovers finished marks, so once they are laid out the frames only
    // repaint them; the last frame runs the full renderer for its evidence.
    drawUncertaintyBands(surface, model);
    if (model.geometry && !done) paintGeometry(surface, model, model.geometry);
    else renderer(surface, model);
    ctx.restore();
    if (drawOn) paintDrawOnHeads(ctx, model, bg, t);
    paintCartesianReferences(surface, model);
  };
  paintFrame(0);
  // A staggered grow runs on a linear clock; each mark applies the easing itself.
  return animate({
    duration: staggered ? anim.duration * STAGGER_STRETCH : anim.duration,
    easing: staggered ? linear : anim.easing,
    onUpdate: (t, raw) => paintFrame(t, raw >= 1),
    onComplete: () => { paintFrame(1, true); onDone(); },
  });
}

/** Staggering needs a few marks to read as a wave (and never applies to sketches). */
function staggerable(model: CartesianModel): boolean {
  if (model.sketch) return false;
  if (model.spec.type === 'scatter') return true;
  return (model.x.categories?.length ?? 0) >= 3;
}

function paintGrowFrame(
  surface: Surface,
  model: CartesianModel,
  renderer: CartesianRenderer,
  t: number,
  staggerEase?: (t: number) => number,
): void {
  // Marks grow from the baseline; leave the shared model clean afterwards so
  // interaction/report code always sees the fully-drawn state.
  model.entranceProgress = t;
  if (staggerEase) {
    model.entranceStagger = ENTRANCE_STAGGER;
    model.entranceEase = staggerEase;
  }
  paintCartesianPlot(surface, model, () => {
    try {
      renderer(surface, model);
    } finally {
      model.entranceProgress = undefined;
      model.entranceStagger = undefined;
      model.entranceEase = undefined;
    }
  });
}

/**
 * Glowing heads that ride each line/area series' leading edge during the
 * draw-on reveal. They sit exactly on the stroke (sampled from the same curve
 * the renderer drew) and fade out before the final frame, which stays the
 * static draw.
 */
function paintDrawOnHeads(ctx: CanvasRenderingContext2D, model: CartesianModel, background: string, t: number): void {
  const geometry = model.geometry;
  if (!geometry || (geometry.kind !== 'line' && geometry.kind !== 'area') || model.sketch) return;
  const fade = t < 0.72 ? 1 : Math.max(0, (1 - t) / 0.28);
  if (!(fade > 0)) return;
  const x = model.plot.x + model.plot.width * t;
  const path = line({ curve: resolveCurve((model.spec as { curve?: CurveType }).curve) });
  const strokeWidth = geometry.metrics.strokeWidth;
  const tracks =
    geometry.kind === 'line'
      ? geometry.series.map((s) => ({ color: s.series.color, alpha: s.alpha, points: s.points }))
      : geometry.bands.map((b) => ({ color: b.series.color, alpha: b.alpha, points: b.points.map((p) => ({ x: p.x, y: p.y1 })) }));
  ctx.save();
  for (const track of tracks) {
    const sampler = new PathSampler();
    path(track.points, sampler);
    const y = sampler.yAt(x);
    if (y === undefined || !Number.isFinite(y)) continue;
    const alpha = fade * track.alpha;
    const glow = strokeWidth * 5;
    const halo = ctx.createRadialGradient(x, y, 0, x, y, glow);
    halo.addColorStop(0, withAlpha(track.color, 0.45 * alpha));
    halo.addColorStop(1, withAlpha(track.color, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(x, y, glow, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.arc(x, y, strokeWidth * 1.6, 0, Math.PI * 2);
    ctx.fillStyle = background;
    ctx.fill();
    ctx.beginPath();
    ctx.arc(x, y, strokeWidth * 1.05, 0, Math.PI * 2);
    ctx.fillStyle = track.color;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
  ctx.restore();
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
    progressKey: 'valueProgress' | 'sweepProgress' | 'morphProgress' | 'entranceProgress';
    extraContext?: Partial<RenderContext>;
    /**
     * Paint frames on a transient view so they never reach the evidence ledger
     * (update transitions, whose static final frame was already drawn and reported).
     */
    transient?: boolean;
    /**
     * Paint the t = 0 frame synchronously, replacing the static final frame
     * before the browser can present it (update morphs start from what was on
     * screen, so showing the destination for a frame would flash).
     */
    paintInitial?: boolean;
    /** The chrome on screen when an update morph began, so axes and annotations glide too. */
    chrome?: ChromeSnapshot;
    /** An entrance: reference lines, trendlines and their labels draw in after the marks. */
    entranceChrome?: boolean;
  },
): AnimationHandle {
  const target = options.transient ? transientSurface(surface) : surface;
  let shown = 0;
  const paint = (t: number, done = false): void => {
    // Chrome stays mid-morph / mid-entrance until the animation completes, even
    // when an overshooting easing passes 1 on the way.
    if (options.chrome) setChromeMorph(target, options.chrome, done ? 1 : Math.min(CHROME_IN_FLIGHT, t));
    if (options.entranceChrome) {
      shown = done ? 1 : Math.min(CHROME_IN_FLIGHT, Math.max(shown, t));
      setChromeEntrance(surface, done ? null : shown);
    }
    surface.overlay.replaceChildren();
    surface.marks.clear();
    target.labels.clear();
    if (!options.transient) surface.evidence.reset(size, options.dataLength, options.background ?? tokens.color.background);
    paintBackground(surface, tokens, options.background);
    renderer(target, spec, tokens, size, { ...options.context, ...options.extraContext, [options.progressKey]: t });
  };
  if (options.paintInitial) paint(0);
  return animate({ duration: options.anim.duration, easing: options.anim.easing, onUpdate: (t, raw) => paint(t, raw >= 1),
    onComplete: () => { paint(1, true); options.onDone(); } });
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
 * Update morph: repaint the marks layer each frame with geometry interpolated
 * from the outgoing frame to the incoming one. With the outgoing frame's
 * `chrome`, the axes, gridlines, tick labels, annotations and trendlines glide
 * from where they were too (the overlay text is rebuilt each frame); without it
 * they sit at the incoming frame's positions. The incoming frame has already
 * been drawn statically (so reports, SSR and test reads see the final state),
 * and the transient surface keeps tween frames out of the render-evidence
 * ledger. The last frame repaints the incoming frame itself, so it is the
 * static draw.
 */
export function runCartesianMorph(
  surface: Surface,
  model: CartesianModel,
  morph: GeometryMorph,
  tokens: ThemeTokens,
  background: string | undefined,
  anim: ResolvedEntrance,
  onFrame: (t: number) => void,
  onDone: () => void,
  chrome?: ChromeSnapshot,
): AnimationHandle {
  const ctx = surface.marks.ctx;
  const bg = background ?? tokens.color.background;
  const transient = transientSurface(surface);
  const moveChrome = !!chrome && chrome.size > 0;
  const paint = (t: number, done = false): void => {
    onFrame(t);
    // Chrome stays mid-morph until the animation completes, even when an
    // overshooting easing passes 1 on the way; the final paint is the static chrome.
    setChromeMorph(transient, chrome, done ? 1 : Math.min(CHROME_IN_FLIGHT, t));
    surface.marks.clear();
    ctx.save();
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, surface.width, surface.height);
    ctx.restore();
    paintCartesianPlot(transient, model, () => paintGeometry(transient, model, morph.at(t)));
    if (!moveChrome) return;
    surface.overlay.replaceChildren();
    transient.labels.clear();
    drawCartesianText(transient, model);
  };
  paint(0);
  return animate({ duration: anim.duration, easing: anim.easing, onUpdate: (t, raw) => paint(t, raw >= 1),
    onComplete: () => { paint(1, true); onDone(); } });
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
