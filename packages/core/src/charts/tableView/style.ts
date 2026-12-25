import type { ThemeTokens } from '../../theme';
import { composite, parseColor, rgbaToCss } from '../../color';
import { readableShade } from '../../color/readable';

export type TableDensity = 'comfortable' | 'standard' | 'compact';
export type TableGridlines = 'horizontal' | 'vertical' | 'both' | 'none';

export interface TableMetrics {
  rowHeight: number;
  headerHeight: number;
  paddingX: number;
  fontSize: number;
  /** Indentation per hierarchy level in stepped (matrix) row headers. */
  indent: number;
  /** Square hit box of an expand/collapse chevron. */
  toggle: number;
  /** Fixed height of an in-cell data bar, centered vertically. */
  barHeight: number;
}

/** Everything a table renderer needs to paint, derived once from the theme. */
export interface TableStyle {
  family: string;
  weight: { normal: number; medium: number; bold: number };
  metrics: TableMetrics;
  gridlines: TableGridlines;
  radius: number;
  dark: boolean;
  color: {
    background: string;
    text: string;
    textMuted: string;
    headerBg: string;
    headerText: string;
    rule: string;
    ruleStrong: string;
    stripe: string;
    hover: string;
    groupBg: string;
    totalBg: string;
    highlight: string;
    accent: string;
  /** The accent, dark enough for text on a header. */
  accentText: string;
    negative: string;
    positive: string;
  };
}

export function densityMetrics(density: TableDensity | undefined, tokens?: Pick<ThemeTokens, 'font'>): TableMetrics {
  const small = tokens?.font.size.small ?? 11;
  const base = tokens?.font.size.base ?? 12;
  if (density === 'compact') {
    return { rowHeight: 26, headerHeight: 30, paddingX: 8, fontSize: small, indent: 14, toggle: 16, barHeight: 10 };
  }
  if (density === 'comfortable') {
    return { rowHeight: 40, headerHeight: 42, paddingX: 14, fontSize: base, indent: 20, toggle: 18, barHeight: 14 };
  }
  return { rowHeight: 32, headerHeight: 36, paddingX: 12, fontSize: base, indent: 18, toggle: 16, barHeight: 12 };
}

/** Composite a translucent tint onto an opaque base so sticky cells stay opaque. */
export function mixColor(base: string, tint: string, alpha: number): string {
  const b = parseColor(base);
  const t = parseColor(tint);
  if (!b || !t) return base;
  return rgbaToCss(composite({ ...t, a: t.a * alpha }, { ...b, a: 1 }));
}

export function resolveTableStyle(
  tokens: ThemeTokens,
  density: TableDensity | undefined,
  gridlines: TableGridlines = 'horizontal',
): TableStyle {
  const c = tokens.color;
  const background = opaque(c.background);
  return {
    family: tokens.font.family,
    weight: { ...tokens.font.weight },
    metrics: densityMetrics(density, tokens),
    gridlines,
    radius: tokens.radius.md,
    dark: tokens.dark,
    color: {
      background,
      text: c.text,
      textMuted: c.textMuted,
      headerBg: mixColor(background, c.surface, 1),
      headerText: c.textMuted,
      rule: c.border,
      ruleStrong: c.axis,
      stripe: mixColor(background, c.text, tokens.dark ? 0.06 : 0.04),
      hover: mixColor(background, c.text, tokens.dark ? 0.06 : 0.035),
      groupBg: mixColor(background, c.surface, tokens.dark ? 0.75 : 0.9),
      totalBg: mixColor(background, c.surface, 1),
      highlight: mixColor(background, c.accent, tokens.dark ? 0.2 : 0.12),
      accent: c.accent,
      accentText: readableShade(c.accent, c.text, mixColor(background, c.surface, 1)),
      negative: c.negative,
      positive: c.positive,
    },
  };
}

function opaque(color: string): string {
  const parsed = parseColor(color);
  if (!parsed || parsed.a >= 1) return color;
  return rgbaToCss(composite(parsed, { r: 255, g: 255, b: 255, a: 1 }));
}

export function fontFor(style: TableStyle, weight: number = style.weight.normal, size = style.metrics.fontSize): string {
  return `normal ${weight} ${size}px ${style.family}`;
}

/** Opaque background of a body row by kind (sticky cells must stay opaque). */
export function rowBackground(style: TableStyle, kind: 'leaf' | 'group' | 'subtotal' | 'grandtotal', stripe: boolean): string {
  if (kind === 'group' || kind === 'subtotal') return style.color.groupBg;
  if (kind === 'grandtotal') return style.color.totalBg;
  return stripe ? style.color.stripe : style.color.background;
}

/** Glyph room reserved beside a sortable header label for its direction arrow. */
export const SORT_GLYPH_SPACE = 16;

export interface StylesheetOptions {
  scope: string;
  stickyHeader: boolean;
  frozenOffsets: readonly number[];
  sketch: boolean;
}

/**
 * Class-scoped CSS for one mounted table. Static presentation lives here instead
 * of per-cell inline styles, so scrolling only rebinds text and the few
 * conditional paints; it also enables row hover and focus rings.
 */
export function tableStylesheet(style: TableStyle, opts: StylesheetOptions): string {
  const S = `.${opts.scope}`;
  const m = style.metrics;
  const c = style.color;
  const horizontal = style.gridlines === 'horizontal' || style.gridlines === 'both';
  const vertical = style.gridlines === 'vertical' || style.gridlines === 'both';
  const rule = opts.sketch ? 'transparent' : c.rule;
  const strong = opts.sketch ? 'transparent' : c.ruleStrong;
  const rows: string[] = [
    `${S}{font:${m.fontSize}px/1.35 ${style.family};color:${c.text};background:${c.background};-webkit-font-smoothing:antialiased}`,
    `${S}>table{border-collapse:separate;border-spacing:0;table-layout:fixed}`,
    `${S} th,${S} td{box-sizing:border-box;padding:0 ${m.paddingX}px;height:${m.rowHeight}px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle;text-align:left;font-weight:${style.weight.normal};border:0}`,
    `${S} thead th{position:${opts.stickyHeader ? 'sticky' : 'relative'};z-index:3;height:${m.headerHeight}px;background:${c.headerBg};color:${c.headerText};font-weight:${style.weight.bold};border-bottom:1px solid ${strong}}`,
    `${S} thead th.gtv-hg{text-align:center;border-bottom:1px solid ${rule}}`,
    `${S} thead th.sorted{color:${c.text}}`,
    `${S} tbody td,${S} tbody th{background:${c.background};${horizontal ? `border-bottom:1px solid ${rule};` : ''}position:relative}`,
    `${S} .a-r{text-align:right}${S} .a-c{text-align:center}`,
    `${S} .num{font-variant-numeric:tabular-nums}`,
    `${S} .tc{font-weight:${style.weight.bold}}`,
    `${S} tr.s>*{background:${c.stripe}}`,
    `${S} tr.k-group>*,${S} tr.k-sub>*{background:${c.groupBg};font-weight:${style.weight.bold}}`,
    `${S} tr.k-sub>*{border-top:1px solid ${rule}}`,
    `${S} tr.k-grand>*,${S} tfoot td,${S} tfoot th{background:${c.totalBg};font-weight:${style.weight.bold};border-top:1px solid ${strong};border-bottom:0}`,
    `${S} tfoot td,${S} tfoot th{position:sticky;bottom:0;z-index:3}`,
    `${S} tbody tr.gtv-r:hover>*{background:${c.hover}}`,
    `${S}.gtv-pick tbody tr.gtv-r{cursor:pointer}`,
    `${S} tbody tr.gtv-r:focus-visible{outline:2px solid ${c.accent};outline-offset:-2px}`,
    `${S} tr.hl>*{background:${c.highlight}}`,
    `${S} tr.sel>*{background:${c.highlight};box-shadow:inset 0 1px 0 ${c.accent},inset 0 -1px 0 ${c.accent}}`,
    `${S} tbody td.hl{background:${c.highlight};box-shadow:inset 0 0 0 1px ${c.accent}}`,
    `${S} tr.sel>*:first-child{box-shadow:inset 3px 0 0 ${c.accent},inset 0 1px 0 ${c.accent},inset 0 -1px 0 ${c.accent}}`,
    `${S} .fz{position:sticky;z-index:2}`,
    `${S} thead th.fz,${S} tfoot .fz{z-index:5}`,
    ...opts.frozenOffsets.map((left, i) => `${S} .fz${i}{left:${left}px}`),
    `${S} .fz-edge{box-shadow:1px 0 0 ${strong}}`,
    `${S} .gs{border-left:1px solid ${rule}}`,
    vertical ? `${S} th+th,${S} td+td,${S} th+td,${S} td+th{border-left:1px solid ${rule}}` : '',
    `${S} .wrap{white-space:normal;text-overflow:clip;line-height:1.3;padding-top:4px;padding-bottom:4px}`,
    `${S} .gtv-sort{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;max-width:100%;cursor:pointer;color:inherit;font:inherit;vertical-align:middle}`,
    `${S} th.a-r .gtv-sort{flex-direction:row-reverse}`,
    `${S} .gtv-sort:focus-visible,${S} .gtv-tog:focus-visible{outline:2px solid ${c.accent};outline-offset:1px;border-radius:3px}`,
    `${S} .gtv-rz{position:absolute;top:0;right:0;bottom:0;width:8px;cursor:col-resize;touch-action:none;outline:none}`,
    `${S} .gtv-rz::after{content:'';position:absolute;top:20%;right:0;bottom:20%;width:2px;border-radius:1px}`,
    `${S} .gtv-rz:hover::after{background:${c.ruleStrong}}${S} .gtv-rz:focus-visible::after{top:0;bottom:0;background:${c.accent}}`,
    `${S}.gtv-sizing{cursor:col-resize;user-select:none}`,
    `${S} .gtv-lbl{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}`,
    `${S} .gtv-glyph{flex:0 0 auto;width:10px;color:${c.accentText};font-size:${Math.max(9, m.fontSize - 1)}px}`,
    `${S} .gtv-sort:hover .gtv-glyph:empty::after{content:'\\2195';color:${c.textMuted}}`,
    `${S} .gtv-val{position:relative;z-index:1;overflow:hidden;text-overflow:ellipsis}`,
    `${S} .gtv-flex{display:flex;align-items:center;gap:6px;min-width:0}`,
    `${S} .a-r>.gtv-flex{justify-content:flex-end}${S} .a-c>.gtv-flex{justify-content:center}`,
    `${S} .gtv-icon{flex:0 0 auto;font-weight:${style.weight.bold}}`,
    `${S} .gtv-bar{position:absolute;top:50%;height:${m.barHeight}px;margin-top:${-m.barHeight / 2}px;border-radius:2px;pointer-events:none}`,
    `${S} .gtv-zero{position:absolute;top:${Math.round((m.rowHeight - m.barHeight) / 2) - 2}px;height:${m.barHeight + 4}px;width:1px;background:${c.ruleStrong};pointer-events:none}`,
    `${S} .gtv-tog{all:unset;box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;width:${m.toggle}px;height:${m.toggle}px;margin-right:4px;border-radius:3px;cursor:pointer;color:${c.textMuted};vertical-align:middle;flex:0 0 auto}`,
    `${S} .gtv-tog:hover{background:${c.hover};color:${c.text}}`,
    `${S} .gtv-tog svg{transition:transform .15s ease}`,
    `${S} .gtv-tog[aria-expanded="false"] svg{transform:rotate(-90deg)}`,
    `${S} .gtv-pad{display:inline-block;width:${m.toggle + 4}px;flex:0 0 auto}`,
    `${S} .gtv-spark{display:block;width:100%;height:${Math.max(12, m.rowHeight - 12)}px;overflow:visible}`,
    `${S} tr.gtv-sp>td{padding:0;border:0;height:auto;background:transparent}`,
    `@media (prefers-reduced-motion:reduce){${S} .gtv-tog svg{transition:none}}`,
  ];
  return rows.filter(Boolean).join('\n');
}
