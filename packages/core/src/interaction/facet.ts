/**
 * Facet hit-testing.
 *
 * Every panel of a trellis is an ordinary cartesian chart with its own
 * interaction model, so the pointer is simply routed to the panel it is in. What
 * is added here is the grid around it: tooltips and picks name the panel, and the
 * crosshair of a line or area is echoed at the same x in every other panel.
 */

import type { Rect } from '../types';
import type { CartesianModel } from '../runtime/cartesian';
import { withAlpha } from '../color';
import type { Hover, HoverPaintState, InteractionModel, LegendHitRegion } from './types';

export interface FacetPanelInteraction {
  /** The facet value as the panel's caption shows it. */
  label: string;
  /** The facet value as it appears in the data. */
  value: unknown;
  /** The part of the grid this panel occupies. */
  cell: Rect;
  model: CartesianModel;
  /** The panel's own hit-testing, in surface coordinates. */
  interaction: InteractionModel | null;
}

export interface FacetInteractionInput {
  field: string;
  region: Rect;
  panels: readonly FacetPanelInteraction[];
  legendHits?: LegendHitRegion[];
}

/** What a facet hover last painted, so the next one can glide or cross-fade from it. */
interface PanelHover {
  panel: number;
  inner: Hover;
  /** The crosshair's x as a share of the plot width: panels share one x scale. */
  at: number;
}

const PANEL_HOVERS = new WeakMap<Hover, PanelHover>();

function distanceTo(cell: Rect, px: number, py: number): number {
  const dx = Math.max(cell.x - px, 0, px - (cell.x + cell.width));
  const dy = Math.max(cell.y - py, 0, py - (cell.y + cell.height));
  return dx * dx + dy * dy;
}

export function buildFacetInteraction({ field, region, panels, legendHits }: FacetInteractionInput): InteractionModel {
  // The gaps between panels belong to the nearest one, as its marks may reach into them.
  const panelAt = (px: number, py: number): number => {
    let nearest = 0;
    for (let i = 1; i < panels.length; i++) {
      if (distanceTo(panels[i].cell, px, py) < distanceTo(panels[nearest].cell, px, py)) nearest = i;
    }
    return nearest;
  };
  return {
    region,
    legendHits,
    hitTest(px, py) {
      const index = panelAt(px, py);
      const inner = panels[index].interaction?.hitTest(px, py);
      return inner ? panelHover(panels, index, inner) : null;
    },
    pick(px, py) {
      const { interaction, value } = panels[panelAt(px, py)];
      const picked = interaction?.pick?.(px, py) ?? null;
      if (picked?.kind !== 'point' || picked.fields.includes(field)) return picked;
      return { ...picked, fields: [...picked.fields, field], tuples: picked.tuples.map((tuple) => [...tuple, value]) };
    },
  };
}

/** A panel's hover, titled with the panel and echoed in the others. */
function panelHover(panels: readonly FacetPanelInteraction[], index: number, inner: Hover): Hover {
  const { label, model } = panels[index];
  const { plot, spec } = model;
  const own: PanelHover = { panel: index, inner, at: (inner.anchorX - plot.x) / plot.width };
  const target = own.at;
  const echo = (ctx: CanvasRenderingContext2D, alpha: number): void => {
    if (spec.type === 'line' || spec.type === 'area') paintGuides(ctx, panels, index, own.at, alpha);
  };
  const { title } = inner.content;
  const hover: Hover = {
    key: `${index}\u0002${inner.key}`,
    anchorX: inner.anchorX,
    anchorY: inner.anchorY,
    content: { ...inner.content, title: title ? `${label} · ${title}` : label },
    draw(ctx) {
      if (inner.draw) inner.draw(ctx);
      else inner.paint?.(ctx, { focus: 1, glide: 1 });
      echo(ctx, 1);
    },
  };
  // Without its own animation (box plots) the highlight has to stay a plain `draw`.
  if (inner.paint) {
    hover.paint = (ctx, state) => {
      const from = state.from && PANEL_HOVERS.get(state.from);
      const stays = from?.panel === index;
      own.at = stays ? from.at + (target - from.at) * state.glide : target;
      if (!from || stays) inner.paint?.(ctx, { ...state, from: from?.inner });
      else crossPanels(ctx, from.inner, inner, state);
      echo(ctx, state.focus);
    };
  }
  PANEL_HOVERS.set(hover, own);
  return hover;
}

/** Entering another panel: there is nothing to glide between, so one highlight fades as the other arrives. */
function crossPanels(ctx: CanvasRenderingContext2D, from: Hover, to: Hover, { focus, glide }: HoverPaintState): void {
  if (glide < 1) from.paint?.(ctx, { focus: focus * (1 - glide), glide: 1 });
  to.paint?.(ctx, { focus: focus * glide, glide: 1 });
}

function paintGuides(
  ctx: CanvasRenderingContext2D,
  panels: readonly FacetPanelInteraction[],
  hovered: number,
  at: number,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = withAlpha(panels[hovered].model.tokens.color.text, 0.18);
  ctx.lineWidth = 1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  panels.forEach(({ model: { plot } }, i) => {
    if (i === hovered) return;
    const x = Math.round(plot.x + at * plot.width) + 0.5;
    ctx.moveTo(x, plot.y);
    ctx.lineTo(x, plot.y + plot.height);
  });
  ctx.stroke();
  ctx.restore();
}
