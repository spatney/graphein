import type { ChartSpec } from '../spec/types';
import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import { composite, parseColor, rgbaToCss } from '../color';
import { cssContrast, READABLE_CONTRAST, readableShade } from '../color/readable';
import { CONTROL_HEIGHT, PRESETS_HEIGHT, SLIDER_HEIGHT, slicerHeight } from '../render/controls';
import { applyTransforms } from '../spec/transform';
import { resolveTheme, type ThemeInput, type ThemeTokens } from '../theme';

/** Root class for browser dashboard chrome. */
export const DASHBOARD_CLASS = 'graphein-dashboard';
/** Class applied to every dashboard view card. */
export const DASHBOARD_CELL_CLASS = 'graphein-dashboard-cell';
/** Class toggled on cards that currently publish an active selection. */
export const DASHBOARD_SOURCE_CLASS = 'is-source';
/** Class of the active-filter bar's buttons. */
export const FILTER_CHIP_CLASS = 'graphein-dashboard-chip';


/** Scoped dashboard chrome styles injected into each browser dashboard root. */
export function dashboardStyles(tokens: ThemeTokens): string {
  const accent = tokens.color.accent;
  const surface = tokens.color.surface;
  return `
.${DASHBOARD_CLASS} > * {
  flex-shrink: 0;
}
.${DASHBOARD_CLASS}:focus {
  outline: none;
}
.${DASHBOARD_CLASS} .${FILTER_CHIP_CLASS}:hover {
  text-decoration: underline;
}
.${DASHBOARD_CLASS} .${FILTER_CHIP_CLASS}:focus-visible {
  outline: 2px solid ${accent};
  outline-offset: 1px;
}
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

/** The least height a navigator card shows its whole control at. */
export function stripCellHeight({ spec, title, subtitle, padding }: DashboardView, tokens: ThemeTokens): number {
  const { font: { size }, spacing } = tokens;
  const line = (px: number): number => Math.round(px * 1.35);
  const inset = padding === 'none' ? 0 : spacing.sm;
  const header = title || subtitle ? spacing.sm + spacing.xs + (title ? line(size.base) : 0) + (subtitle ? line(size.small) + 2 : 0) : 0;
  const control = spec.type === 'range' || spec.type === 'dateRange'
    ? SLIDER_HEIGHT + (spec.type === 'dateRange' && spec.presets !== false ? PRESETS_HEIGHT : 0)
    : CONTROL_HEIGHT;
  return header + inset * 2 + slicerHeight(tokens, control, spec.title) + 2;
}

/** Flatten a translucent color onto what is behind it; undefined when either isn't a plain color. */
export function opaqueBackground(color: string, behind?: string): string | undefined {
  const foreground = parseColor(color);
  if (!foreground || ![foreground.r, foreground.g, foreground.b, foreground.a].every(Number.isFinite)) return undefined;
  if (foreground.a === 1) return rgbaToCss(foreground);
  const background = behind ? parseColor(behind) : null;
  if (!background || background.a !== 1 ||
    ![background.r, background.g, background.b].every(Number.isFinite)) return undefined;
  return rgbaToCss({ ...composite(foreground, background), a: 1 });
}

/** What the dashboard header says. */
export function pageTitle(dash: DashboardSpec): { text?: string; subtitle?: string } {
  const { title, subtitle } = dash;
  if (typeof title !== 'object') return { text: title, subtitle };
  return { text: title.text, subtitle: subtitle ?? title.subtitle };
}

/** How a view's card looks, and what its chart is painted with to match. */
export interface CardStyle {
  theme: ThemeInput | undefined;
  tokens: ThemeTokens;
  /** CSS background of the card itself. */
  background: string;
  /** Background handed to the chart inside. */
  chartBackground: string;
}

/**
 * A card follows its view's own theme, and its chart shows the card's `background`
 * instead of covering it. Inherited text colors that background makes hard to read
 * are replaced: by the theme's light or dark counterpart, or for muted text by a
 * stronger shade. A view's own `theme` is taken as is.
 */
export function cardStyle({ spec, background, frame }: DashboardView, dash: DashboardSpec): CardStyle {
  const theme = spec.theme ?? dash.theme;
  const tokens = resolveTheme(theme);
  const { surface } = tokens.color;
  if (!background) return { theme, tokens, background: frame === false ? 'transparent' : surface, chartBackground: surface };
  const flat = opaqueBackground(background, dash.background ?? resolveTheme(dash.theme).color.background);
  // A gradient or image can only show through a transparent chart.
  if (!flat) return { theme, tokens, background, chartBackground: 'transparent' };
  const readable = spec.theme === undefined ? readableTheme(theme, flat) : theme;
  return { theme: readable, tokens: resolveTheme(readable), background, chartBackground: flat };
}

function readableTheme(theme: ThemeInput | undefined, background: string): ThemeInput | undefined {
  const overrides = typeof theme === 'object' ? theme : { base: theme };
  const own = resolveTheme(theme).color;
  const counterpart = { ...overrides, base: resolveTheme(theme).dark ? 'light' : 'dark' };
  const other = resolveTheme(counterpart).color;
  const contrast = cssContrast(own.text, background);
  const switches = contrast < READABLE_CONTRAST && cssContrast(other.text, background) > contrast;
  const chosen = switches ? counterpart : overrides;
  const { text, textMuted } = switches ? other : own;
  const muted = overrides.color?.textMuted ? textMuted : readableShade(textMuted, text, background);
  if (muted !== textMuted) return { ...chosen, color: { ...chosen.color, textMuted: muted } };
  return switches ? chosen : theme;
}

/** The dashboard as its views see it: its shared rows are what the page's own `transform` makes of them. */
export function withSharedRows(dash: DashboardSpec): DashboardSpec {
  const { transform, ...page } = dash;
  return transform?.length ? { ...page, data: page.data && applyTransforms(transform, page.data) } : dash;
}

/** A (wired) view's spec with what it inherits from the dashboard filled in. */
export function inheritInto(view: DashboardView, dash: DashboardSpec): ChartSpec {
  const { spec } = view;
  const style = cardStyle(view, dash);
  const next = { ...spec } as ChartSpec & { data?: unknown; theme?: unknown; background?: string; title?: unknown };
  if (next.data == null && dash.data) next.data = dash.data;
  next.locale ??= dash.locale;
  next.theme = style.theme;
  if (next.background == null) next.background = style.chartBackground;
  // The card's own title replaces the chart's.
  if (view.title || view.subtitle) delete next.title;
  return next as ChartSpec;
}
