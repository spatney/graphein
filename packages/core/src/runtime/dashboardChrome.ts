import type { ChartSpec } from '../spec/types';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { ThemeTokens } from '../theme';

/** Root class for browser dashboard chrome. */
export const DASHBOARD_CLASS = 'graphein-dashboard';
/** Class applied to every dashboard view card. */
export const DASHBOARD_CELL_CLASS = 'graphein-dashboard-cell';
/** Class toggled on cards that currently publish an active selection. */
export const DASHBOARD_SOURCE_CLASS = 'is-source';

/** Scoped dashboard chrome styles injected into each browser dashboard root. */
export function dashboardStyles(tokens: ThemeTokens): string {
  const accent = tokens.color.accent;
  const surface = tokens.color.surface;
  return `
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}[data-framed="true"] {
  transition: border-color 120ms ease, background-color 120ms ease;
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}[data-framed="true"]:hover {
  border-color: ${accent};
  background-color: ${surface};
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}:focus-visible {
  outline: 2px solid ${accent};
  outline-offset: 2px;
}
.${DASHBOARD_CLASS} .${DASHBOARD_CELL_CLASS}.${DASHBOARD_SOURCE_CLASS} {
  border-color: ${accent};
  box-shadow: inset 0 0 0 1px ${accent};
}
`;
}

/**
 * Height for a navigator-strip cell. Slider-based slicers (`dateRange`, `range`)
 * need room for their header, preset chips, and the dual-slider track + thumbs,
 * which the default compact height clips; titled cards add a header bar on top.
 */
export function stripCellHeight(view: DashboardView, rowHeight: number): number {
  const titled = !!(view.title || view.subtitle);
  const titlePad = titled ? 30 : 0;
  const base = Math.max(96, rowHeight + 8);
  if (view.spec.type === 'dateRange') return Math.max(base, 150 + titlePad);
  if (view.spec.type === 'range') return Math.max(base, 132 + titlePad);
  return Math.max(base, 96 + titlePad);
}

/** Inherit the dashboard's data/theme/background onto a (wired) view spec. */
export function inheritInto(spec: ChartSpec, dash: DashboardSpec, tokens: ThemeTokens, suppressTitle = false): ChartSpec {
  const next = { ...spec } as ChartSpec & { data?: unknown; theme?: unknown; background?: string; title?: unknown };
  if (next.data == null && dash.data) next.data = dash.data;
  next.theme = spec.theme ?? dash.theme;
  if (next.background == null) next.background = tokens.color.surface;
  if (suppressTitle) delete next.title;
  return next as ChartSpec;
}
