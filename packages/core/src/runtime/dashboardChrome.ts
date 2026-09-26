import type { ChartSpec } from '../spec/types';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { ThemeTokens } from '../theme';

export const DASHBOARD_CLASS = 'graphein-dashboard';
export const DASHBOARD_CELL_CLASS = 'graphein-dashboard-cell';
export const DASHBOARD_SOURCE_CLASS = 'is-source';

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

export function stripCellHeight(view: DashboardView, rowHeight: number): number {
  const titled = !!(view.title || view.subtitle);
  const titlePad = titled ? 30 : 0;
  const base = Math.max(96, rowHeight + 8);
  if (view.spec.type === 'dateRange') return Math.max(base, 150 + titlePad);
  if (view.spec.type === 'range') return Math.max(base, 132 + titlePad);
  return Math.max(base, 96 + titlePad);
}

export function inheritInto(spec: ChartSpec, dash: DashboardSpec, tokens: ThemeTokens, suppressTitle = false): ChartSpec {
  const next = { ...spec } as ChartSpec & { data?: unknown; theme?: unknown; background?: string; title?: unknown };
  if (next.data == null && dash.data) next.data = dash.data;
  next.theme = spec.theme ?? dash.theme;
  if (next.background == null) next.background = tokens.color.surface;
  if (suppressTitle) delete next.title;
  return next as ChartSpec;
}
