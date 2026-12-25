/**
 * InteractionController — the single owner of pointer events for a Surface.
 *
 * Created once per chart instance; handed a fresh `InteractionModel` on every
 * redraw. It throttles pointer moves to one rAF, hit-tests against the current
 * model, paints the highlight onto the interaction canvas, and drives the HTML
 * tooltip. Hover never touches the marks layer.
 *
 * Hovers that expose an animated `paint` get a short, retargetable motion loop:
 * focus fades in when the pointer arrives and out when it leaves, and moving
 * between marks glides the highlight from the previous hover to the new one.
 */

import type { Surface } from '../render/surface';
import type { ThemeTokens } from '../theme';
import { interactionMotionDisabled } from '../animation/env';
import { cubicOut } from '../animation/easing';
import { Tooltip } from './tooltip';
import type { Hover, InteractionModel, LegendHitRegion } from './types';
import type { SelectionValue } from '../spec/selection';

/** Focus fade (ms) when a hover starts or ends. */
const FOCUS_MS = 160;
/** Glide (ms) between consecutive hovers. */
const GLIDE_MS = 180;

/** How the controller publishes a click/tap selection from the current model. */
export interface ControllerSelect {
  /** Called with the picked value (or `null` when empty space is clicked). */
  onPick?(value: SelectionValue | null): void;
  /** Called when an interactive legend swatch is clicked. */
  onLegendToggle?(hit: LegendHitRegion, event: MouseEvent): void;
  /** Called when the pointer (or keyboard) reaches another mark, and with `null` when it leaves. */
  onHover?(value: SelectionValue | null): void;
}

function resolveLegendHit(model: InteractionModel, px: number, py: number): LegendHitRegion | null {
  for (const hit of model.legendHits ?? []) {
    const r = hit.rect;
    if (px >= r.x && px <= r.x + r.width && py >= r.y && py <= r.y + r.height) return hit;
  }
  return null;
}

export function eventToSurfacePoint(surface: Surface, event: Pick<PointerEvent, 'clientX' | 'clientY'>): { x: number; y: number } {
  const rect = surface.root.getBoundingClientRect();
  const scaleX = rect.width > 0 ? surface.width / rect.width : 1;
  const scaleY = rect.height > 0 ? surface.height / rect.height : 1;
  return {
    x: (event.clientX - rect.left) * scaleX,
    y: (event.clientY - rect.top) * scaleY,
  };
}

function clock(): number {
  return globalThis.performance?.now() ?? Date.now();
}

export class InteractionController {
  private model: InteractionModel | null = null;
  private tokens: ThemeTokens;
  private readonly tooltip: Tooltip;

  private raf = 0;
  private pending: { x: number; y: number } | null = null;
  // The last pointer position inside the surface, so a redraw can re-resolve
  // the hover under a pointer that hasn't moved.
  private lastPoint: { x: number; y: number } | null = null;
  private pointerInside = false;
  private activeKey: string | null = null;
  // Set while a drag (brush, pan) owns the pointer.
  private suspended = false;
  // The mark last published by a hover selection, so a redraw it causes doesn't publish again.
  private hoveredKey: string | null = null;
  private selectCfg: ControllerSelect | null = null;
  private pickable = false;

  // Animated highlight state. `shown` is the hover being painted (it outlives
  // `activeKey` while focus fades out); `from` is the hover being glided from.
  private shown: Hover | null = null;
  private from: Hover | undefined;
  private focus = 0;
  private focusFrom = 0;
  private focusTarget = 0;
  private focusStart = 0;
  private glideStart = 0;
  private motionRaf = 0;
  private scheduling = false;
  private ranSynchronously = false;

  constructor(
    private readonly surface: Surface,
    tokens: ThemeTokens,
  ) {
    this.tokens = tokens;
    this.tooltip = new Tooltip(surface.root, tokens);
    const root = surface.root;
    root.addEventListener('pointermove', this.onMove);
    root.addEventListener('pointerleave', this.onLeave);
    root.addEventListener('pointerdown', this.onMove);
    root.addEventListener('click', this.onClick);
  }

  /** Install the model for the current frame (or `null` to disable hover). */
  setModel(model: InteractionModel | null, tokens: ThemeTokens): void {
    this.model = model;
    this.tokens = tokens;
    this.tooltip.setTokens(tokens);
    // The per-frame surface.clear() already wiped the interaction canvas and
    // any prior highlight; drop the active hover so the next move re-resolves.
    this.activeKey = null;
    this.stopMotion();
    this.shown = null;
    this.from = undefined;
    this.pickable = Boolean(model?.pick || model?.legendHits?.length);
    if (!model) {
      this.focus = 0;
      this.tooltip.hide();
      return;
    }
    // A redraw under a resting pointer (a click selection, a cross-filter, an
    // update) re-resolves the hover right away and keeps its focus, instead of
    // dropping the highlight until the pointer moves again.
    if (this.pointerInside && this.lastPoint) {
      this.pending = this.lastPoint;
      if (!this.raf) this.raf = requestAnimationFrame(this.flush);
    } else this.focus = 0;
  }

  /**
   * Repaint the current hover against the latest frame geometry — called when an
   * entrance or update transition settles, so focus drawn mid-animation lands on
   * the finished marks.
   */
  refresh(): void {
    if (!this.shown || this.activeKey === null || this.motionRaf) return;
    const ctx = this.surface.interaction.ctx;
    ctx.clearRect(0, 0, this.surface.width, this.surface.height);
    if (this.animated(this.shown)) this.shown.paint(ctx, { focus: this.focus, glide: 1 });
    else this.paintHighlight(this.shown);
  }

  /** Wire click/tap selection for this chart (or `null` to disable it). */
  setSelect(cfg: ControllerSelect | null): void {
    this.selectCfg = cfg;
  }

  /** Keep hover out of the way while a drag is under way. */
  suspend(active: boolean): void {
    this.suspended = active;
    if (active) this.onLeave();
  }

  /** Show what is at a point as if the pointer were there, or nothing. For keyboard navigation. */
  hoverAt(point: { x: number; y: number } | null): Hover | null {
    if (!this.model || !point) {
      this.onLeave();
      return null;
    }
    this.pointerInside = true;
    this.lastPoint = point;
    const hover = this.model.hitTest(point.x, point.y);
    if (hover) this.render(hover);
    else this.clearHover();
    this.publishHover(hover, point);
    return hover;
  }

  /** Pick what is at a point, as a click there would. */
  pickAt(point: { x: number; y: number }): void {
    if (this.model?.pick && this.selectCfg?.onPick) this.selectCfg.onPick(this.model.pick(point.x, point.y));
  }

  private publishHover(hover: Hover | null, point: { x: number; y: number } | null): void {
    const { onHover } = this.selectCfg ?? {};
    const key = hover?.key ?? null;
    if (!onHover || key === this.hoveredKey) return;
    this.hoveredKey = key;
    onHover(hover && point ? (this.model?.pick?.(point.x, point.y) ?? null) : null);
  }

  private readonly onMove = (e: PointerEvent): void => {
    if (!this.model || this.suspended) return;
    this.pending = eventToSurfacePoint(this.surface, e);
    this.lastPoint = this.pending;
    this.pointerInside = true;
    if (!this.raf) this.raf = requestAnimationFrame(this.flush);
  };

  private readonly onLeave = (): void => {
    if (this.raf) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
    this.pending = null;
    this.pointerInside = false;
    this.lastPoint = null;
    this.clearHover();
    this.publishHover(null, null);
  };

  private readonly onClick = (e: PointerEvent): void => {
    const cfg = this.selectCfg;
    const model = this.model;
    if (!cfg || !model) return;
    const { x: px, y: py } = eventToSurfacePoint(this.surface, e);
    const onLegendToggle = cfg.onLegendToggle;
    const legendHit = onLegendToggle ? resolveLegendHit(model, px, py) : null;
    if (legendHit && onLegendToggle) {
      onLegendToggle(legendHit, e);
      return;
    }
    if (model.pick && cfg.onPick) cfg.onPick(model.pick(px, py));
  };

  private readonly flush = (): void => {
    this.raf = 0;
    const pt = this.pending;
    this.pending = null;
    if (!pt || !this.model) return;

    const hover = this.model.hitTest(pt.x, pt.y);
    if (hover) this.render(hover);
    else this.clearHover();
    this.publishHover(hover, pt);
  };

  private render(hover: Hover): void {
    if (hover.key !== this.activeKey) {
      this.activeKey = hover.key;
      this.tooltip.setContent(hover.content);
      this.show(hover);
    }
    this.tooltip.place(hover.anchorX, hover.anchorY, this.surface.width, this.surface.height);
    if (this.clickable) this.surface.root.style.cursor = 'pointer';
  }

  /** Whether a click on a mark does something, which the cursor should show. */
  private get clickable(): boolean {
    return this.pickable && Boolean(this.selectCfg?.onPick || this.selectCfg?.onLegendToggle);
  }

  private animated(hover: Hover | null): hover is Hover & Required<Pick<Hover, 'paint'>> {
    return Boolean(hover?.paint) && !interactionMotionDisabled();
  }

  private show(hover: Hover): void {
    if (!this.animated(hover)) {
      this.stopMotion();
      this.shown = hover;
      this.from = undefined;
      this.focus = 1;
      this.paintHighlight(hover);
      return;
    }
    // Glide from whatever is on screen (including a hover still fading out).
    const previous = this.shown && this.focus > 0 && this.animated(this.shown) ? this.shown : undefined;
    this.from = previous;
    this.glideStart = clock();
    this.shown = hover;
    this.retargetFocus(1);
    this.kick();
  }

  private clearHover(): void {
    if (this.activeKey === null) {
      if (!this.shown) this.focus = 0;
      // A redraw resets the active key while the tooltip may still be up (the
      // pointer was resting); if the re-check under it finds nothing, it must go.
      this.tooltip.hide();
      if (this.clickable) this.surface.root.style.cursor = '';
      return;
    }
    this.activeKey = null;
    this.tooltip.hide();
    if (this.clickable) this.surface.root.style.cursor = '';
    if (this.animated(this.shown) && this.focus > 0) {
      this.retargetFocus(0);
      this.kick();
      return;
    }
    this.stopMotion();
    this.shown = null;
    this.from = undefined;
    this.focus = 0;
    this.surface.interaction.ctx.clearRect(0, 0, this.surface.width, this.surface.height);
  }

  private retargetFocus(target: number): void {
    this.focusFrom = this.focus;
    this.focusTarget = target;
    // Already there: nothing to fade, so the loop only runs for a glide.
    this.focusStart = this.focus === target ? -Infinity : clock();
  }

  private kick(): void {
    if (this.motionRaf) return;
    this.scheduling = true;
    this.ranSynchronously = false;
    const id = requestAnimationFrame(this.tick);
    this.scheduling = false;
    // When the callback already ran inside requestAnimationFrame, no frame is pending.
    this.motionRaf = this.ranSynchronously ? 0 : id;
  }

  private stopMotion(): void {
    if (this.motionRaf) cancelAnimationFrame(this.motionRaf);
    this.motionRaf = 0;
  }

  private readonly tick = (): void => {
    // A synchronous requestAnimationFrame (tests, some embedded hosts) can't
    // animate; settle on the final state rather than recursing frame by frame.
    const settle = this.scheduling;
    if (settle) this.ranSynchronously = true;
    this.motionRaf = 0;
    const now = clock();
    const focusT = settle ? 1 : Math.min(1, (now - this.focusStart) / FOCUS_MS);
    const glideT = settle || !this.from ? 1 : Math.min(1, (now - this.glideStart) / GLIDE_MS);
    this.focus = this.focusFrom + (this.focusTarget - this.focusFrom) * cubicOut(focusT);
    const ctx = this.surface.interaction.ctx;
    ctx.clearRect(0, 0, this.surface.width, this.surface.height);
    const hover = this.shown;
    if (hover?.paint && this.focus > 0) {
      hover.paint(ctx, { focus: this.focus, glide: this.from ? cubicOut(glideT) : 1, from: this.from });
    }
    if (focusT >= 1 && glideT >= 1) {
      this.from = undefined;
      if (this.focusTarget === 0) this.shown = null;
      return;
    }
    if (!settle) this.kick();
  };

  private paintHighlight(hover: Hover): void {
    const ctx = this.surface.interaction.ctx;
    ctx.clearRect(0, 0, this.surface.width, this.surface.height);
    if (hover.draw) hover.draw(ctx);
    else hover.paint?.(ctx, { focus: 1, glide: 1 });
  }

  destroy(): void {
    if (this.raf) cancelAnimationFrame(this.raf);
    this.stopMotion();
    const root = this.surface.root;
    root.removeEventListener('pointermove', this.onMove);
    root.removeEventListener('pointerleave', this.onLeave);
    root.removeEventListener('pointerdown', this.onMove);
    root.removeEventListener('click', this.onClick);
    this.tooltip.destroy();
  }
}
