/**
 * Headless dashboard composition — `renderDashboardToContext`.
 *
 * Lays a dashboard's views out on the same responsive grid as the browser
 * runtime, then paints each view onto one canvas via {@link renderChartToContext}
 * translated into its cell. No DOM: the whole page rasterizes to a single PNG
 * server-side, and the per-view reports fold into one aggregate {@link RenderReport}.
 */

import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { aggregateDashboardReports, type RenderDiagnostic, type RenderReport, type DashboardRenderReport } from './report';
import type { HeadlessTarget } from './headless';
import type { Size } from '../types';
import { resolveTheme, type ThemeInput, type ThemeTokens } from '../theme';
import { contrastRatio, parseColor, readableTextColor, rgbaToCss } from '../color';
import { fitLabel, labelBox, LabelLedger, recordLabel, type LabelRole } from '../render/labelLedger';
import { paintCanvasText } from '../render/overlayText';
import { SvgContext } from '../render/svgContext';
import { fontString, measureText, withTextMeasurement } from '../render/text';
import { roundedRect } from '../shape';
import {
  resolveDashboardLayout,
  resolveDashboardSections,
  placeViews,
  inheritInto,
  stripCellHeight,
  type WiredView,
} from './dashboard';
import { cardStyle, opaqueBackground, pageTitle, withSharedRows, type CardStyle } from './dashboardChrome';
import { activeFilters } from './dashboardFilterBar';
import { DEFAULT_BREAKPOINTS, partitionDashboardViews, stripColumns } from './dashboardLayout';
import { wireViews } from './wire';
import type { ChartSet } from '../charts/registry';
import type { drawDebugCanvas } from './debugCanvas';
import { renderChartToContext } from './headless';
import { createSelectionStore } from '../interaction/store';
import { withLocale } from '../format';

const HEADER_H = 44;
const SECTION_TITLE_H = 26;
const SECTION_SUBTITLE_H = 18;
const CARD_HEADER_TITLE_H = 22;
const CARD_HEADER_SUBTITLE_H = 18;
const ACCENT_W = 5;


function explicitTextColor(theme: ThemeInput | undefined, key: 'text' | 'textMuted'): boolean {
  if (typeof theme === 'string') return theme !== 'light' && theme !== 'dark';
  if (!theme) return false;
  return typeof theme.color?.[key] === 'string' ||
    (theme.base !== undefined && theme.base !== 'light' && theme.base !== 'dark');
}

/** Resolve chrome text colour, preserving explicit caller tokens even if they are low-contrast. */
function chromeTextColor(
  tokens: ThemeTokens, theme: ThemeInput | undefined, key: 'text' | 'textMuted', background: string,
): string {
  const preferred = tokens.color[key];
  if (explicitTextColor(theme, key)) return preferred;
  const backdrop = parseColor(background);
  const foreground = parseColor(preferred);
  if (!backdrop || backdrop.a !== 1 || !foreground) return preferred;
  const visible = parseColor(opaqueBackground(preferred, background) ?? preferred)!;
  return contrastRatio(visible, backdrop) >= 4.5 ? preferred : rgbaToCss(readableTextColor(backdrop));
}

interface GridSlot { x: number; y: number; w: number; h: number }
interface CardBox { cx: number; cy: number; cw: number; ch: number; overlapsPaintedCard: boolean }
interface CardMetrics {
  style: CardStyle;
  framed: boolean;
  hasHeader: boolean;
  inset: number;
  headerH: number;
  cardTitleHeight: number;
  cardBackdrop: string;
}

function overlapsSlot(a: GridSlot, b: GridSlot): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function cardMetrics(
  view: WiredView,
  style: CardStyle,
  pageBackground: string,
  pageBackdrop: string,
  overlapsPaintedCard: boolean,
): CardMetrics {
  const { tokens } = style;
  const framed = view.frame ?? true;
  const hasHeader = !!(view.title || view.subtitle);
  const inset = view.padding === 'none' ? 0 : tokens.spacing.sm;
  const cardTitleHeight = Math.max(CARD_HEADER_TITLE_H, Math.ceil(tokens.font.size.base * 1.2) + 4);
  const cardSubtitleHeight = Math.max(CARD_HEADER_SUBTITLE_H, Math.ceil(tokens.font.size.small * 1.2) + 4);
  const headerH = hasHeader
    ? tokens.spacing.sm +
      (view.title ? cardTitleHeight : 0) +
      (view.subtitle ? cardSubtitleHeight : 0) +
      tokens.spacing.xs
    : 0;
  const cardBackground = view.background ?? (framed ? tokens.color.surface : pageBackground);
  // When cards intentionally overlap, a translucent front card may sit over
  // arbitrary chart pixels; don't invent a page-backed opaque colour for its text audit.
  const cardBackdrop = opaqueBackground(cardBackground, overlapsPaintedCard ? undefined : pageBackdrop) ?? cardBackground;
  return { style, framed, hasHeader, inset, headerH, cardTitleHeight, cardBackdrop };
}

/** Paint and ledger a dashboard chrome label for later aggregate diagnostics. */
function text(
  target: HeadlessTarget,
  ledger: LabelLedger,
  opts: {
    text: string;
    x: number;
    y: number;
    width?: number;
    color: string;
    size: number;
    family: string;
    weight?: number | string;
    role: LabelRole;
    align?: 'left' | 'center' | 'right';
    background?: string;
    path?: string;
  },
): void {
  const font = fontString(opts.size, opts.family, opts.weight ?? 400);
  const fitted = fitLabel(opts.text, opts.width, font);
  const overlay = {
    left: opts.x,
    top: opts.y,
    width: opts.width,
    text: fitted.text,
    color: opts.color,
    size: opts.size,
    align: opts.align,
  };
  paintCanvasText(target.marks, {
    x: opts.x,
    y: opts.y,
    text: fitted.text,
    font,
    color: opts.color,
    size: opts.size,
    align: opts.align,
    baseline: 'top',
  });
  const box = labelBox(overlay, font);
  recordLabel(ledger, {
    role: opts.role,
    text: fitted.text,
    fullText: opts.text,
    truncated: fitted.truncated,
    box: box.box,
    angle: box.angle,
    size: opts.size,
    budget: opts.width,
    color: opts.color,
    opacity: 1,
    background: opts.background,
    path: opts.path,
  });
}


interface HeadlessDashboardState {
  readonly target: HeadlessTarget;
  readonly spec: DashboardSpec;
  readonly ctx: CanvasRenderingContext2D;
  readonly tokens: ThemeTokens;
  readonly layout: ReturnType<typeof resolveDashboardLayout>;
  readonly gap: number;
  readonly pad: number;
  readonly pageW: number;
  readonly pageX: number;
  readonly innerW: number;
  readonly ledger: LabelLedger;
  readonly diagnostics: RenderDiagnostic[];
  readonly reports: NonNullable<RenderReport['views']>;
  readonly clippedViews: RenderDiagnostic[];
  readonly viewIndices: Map<string, number>;
  readonly pageBackground: string;
  readonly pageBackdrop: string;
  readonly store: ReturnType<typeof createSelectionStore>;
  cursorY: number;
  naturalRight: number;
  naturalBottom: number;
}

class HeadlessDashboardPainter {
  private readonly breakpoints: { maxWidth: number; cols: number }[];

  /** Without `charts` it only lays the page out, leaving every card empty. */
  constructor(
    private readonly state: HeadlessDashboardState,
    private readonly charts?: ChartSet,
    private readonly drawDebug?: typeof drawDebugCanvas,
  ) {
    this.breakpoints = (state.layout.breakpoints ?? DEFAULT_BREAKPOINTS).slice().sort((a, b) => a.maxWidth - b.maxWidth);
  }

  run(): DashboardRenderReport {
    this.compose();
    this.appendClippedDiagnostics();
    return aggregateDashboardReports({
      spec: this.state.spec,
      size: { width: this.state.target.width, height: this.state.target.height },
      views: this.state.reports,
      labels: this.state.ledger.records,
      suppressedLabels: this.state.ledger.suppressed,
      diagnostics: this.state.diagnostics,
    });
  }

  /** What the page needs to show every view in full. */
  measure(): Size {
    this.compose();
    return this.neededSize();
  }

  private compose(): void {
    const { spec } = this.state;
    const wired = wireViews(spec.views as DashboardView[], spec.interactions ?? 'auto', spec.data) as WiredView[];
    this.seedParams(wired);
    this.paintBackground();
    this.paintHeader();
    if (spec.filterBar) this.paintFilterBar(wired);
    // Use the same navigator-vs-grid partition as the browser so headless output
    // cannot drift from DOM layout for compact slicers or explicitly sectioned views.
    const { stripViews, gridViews } = partitionDashboardViews(wired, this.state.layout);
    if (stripViews.length) this.paintNavigator(stripViews);
    this.paintSections(resolveDashboardSections(gridViews, this.state.layout));
  }

  private textColor(key: 'text' | 'textMuted'): string {
    return chromeTextColor(this.state.tokens, this.state.spec.theme, key, this.state.pageBackdrop);
  }

  private seedParams(wired: readonly WiredView[]): void {
    const { spec, store } = this.state;
    // Seed dashboard/view param values for static composed views without
    // clobbering an externally shared selection store.
    for (const { name, select, value } of [...(spec.params ?? []), ...wired.flatMap((view) => view.spec.params ?? [])]) {
      if (select) store.define?.(name, select);
      if (value !== undefined && store.get(name) == null) store.set(name, value ?? null);
    }
  }

  private paintBackground(): void {
    const { ctx, spec, tokens, target } = this.state;
    ctx.save();
    ctx.fillStyle = spec.background ?? tokens.color.background;
    ctx.fillRect(0, 0, target.width, target.height);
    ctx.restore();
  }

  private paintHeader(): void {
    const s = this.state;
    // ---- Header: accent rule + title + subtitle ----------------------------
    const { text: titleText, subtitle } = pageTitle(s.spec);
    if (!titleText && !subtitle) return;
    const subtitleOffset = titleText ? 2 + Math.ceil(s.tokens.font.size.title * 1.2) + 2 : 2;
    const headerHeight = Math.max(HEADER_H, subtitle
      ? subtitleOffset + Math.ceil(s.tokens.font.size.small * 1.2) + 4
      : 2 + Math.ceil(s.tokens.font.size.title * 1.2) + 4);
    s.ctx.save();
    s.ctx.fillStyle = s.tokens.color.accent;
    s.ctx.fillRect(s.pageX + s.pad, s.cursorY + 2, ACCENT_W, 30);
    if (titleText) this.paintPageTitle(titleText);
    if (subtitle) this.paintPageSubtitle(subtitle, subtitleOffset);
    s.ctx.restore();
    s.cursorY += headerHeight;
  }

  /** The selections this page was seeded with, in the words of the browser's filter bar but without its buttons. */
  private paintFilterBar(wired: readonly WiredView[]): void {
    const s = this.state;
    const filters = withLocale(s.spec.locale, () => activeFilters(s.spec, wired, s.store));
    if (!filters.length) return;
    const { color, font, spacing } = s.tokens;
    const chipFont = fontString(font.size.small, font.family, font.weight.medium);
    const height = Math.ceil(font.size.small * 1.2) + spacing.xs * 2 + 2;
    const left = s.pageX + s.pad;
    let x = left;
    for (const filter of filters) {
      const width = Math.min(s.innerW, Math.ceil(measureText(filter.text, chipFont).width) + spacing.sm * 2 + 2);
      if (x > left && x + width > left + s.innerW) {
        x = left;
        s.cursorY += height + spacing.xs;
      }
      s.ctx.save();
      s.ctx.beginPath();
      roundedRect(s.ctx, x + 0.5, s.cursorY + 0.5, width - 1, height - 1, height / 2);
      s.ctx.fillStyle = color.surface;
      s.ctx.fill();
      s.ctx.lineWidth = 1;
      s.ctx.strokeStyle = color.border;
      s.ctx.stroke();
      text(s.target, s.ledger, {
        text: filter.text, x: x + spacing.sm + 1, y: s.cursorY + spacing.xs + 1, width: width - spacing.sm * 2 - 2,
        color: color.text, size: font.size.small, family: font.family, weight: font.weight.medium,
        role: 'other', path: '/filterBar', background: color.surface,
      });
      s.ctx.restore();
      x += width + spacing.sm;
    }
    s.cursorY += height + s.gap;
    s.naturalBottom = Math.max(s.naturalBottom, s.cursorY);
  }

  private paintPageTitle(title: string): void {
    const s = this.state;
    text(s.target, s.ledger, {
      text: title, x: s.pageX + s.pad + 14, y: s.cursorY + 2,
      width: Math.max(1, s.innerW - 14), color: this.textColor('text'),
      size: s.tokens.font.size.title, family: s.tokens.font.family,
      weight: s.tokens.font.weight.bold, role: 'title', path: '/title', background: s.pageBackdrop,
    });
  }

  private paintPageSubtitle(subtitle: string, subtitleOffset: number): void {
    const s = this.state;
    text(s.target, s.ledger, {
      text: subtitle, x: s.pageX + s.pad + 14, y: s.cursorY + subtitleOffset,
      width: Math.max(1, s.innerW - 14), color: this.textColor('textMuted'),
      size: s.tokens.font.size.small, family: s.tokens.font.family,
      weight: s.tokens.font.weight.normal, role: 'subtitle', path: '/subtitle', background: s.pageBackdrop,
    });
  }

  private paintNavigator(stripViews: WiredView[]): void {
    const s = this.state;
    // ---- Navigator strip ---------------------------------------------------
    const perRow = stripColumns(stripViews.length, s.innerW, s.gap);
    const cellW = (s.innerW - s.gap * (perRow - 1)) / perRow;
    for (let start = 0; start < stripViews.length; start += perRow) {
      const row = stripViews.slice(start, start + perRow);
      const height = Math.max(...row.map((view) => stripCellHeight(view, s.tokens)));
      row.forEach((view, col) => this.renderCard(view, s.pageX + s.pad + col * (cellW + s.gap), s.cursorY, cellW, height, false));
      s.cursorY += height + s.gap;
    }
    s.naturalBottom = Math.max(s.naturalBottom, s.cursorY);
  }

  private paintSections(sections: ReturnType<typeof resolveDashboardSections>): void {
    for (const section of sections) {
      // ---- Responsive tile grids / optional sections -------------------------
      this.paintSectionHeader(section);
      if (section.collapsed) {
        this.state.naturalBottom = Math.max(this.state.naturalBottom, this.state.cursorY);
        this.state.cursorY += this.state.gap;
      } else {
        this.paintSectionCards(section);
      }
    }
  }

  private paintSectionHeader(section: ReturnType<typeof resolveDashboardSections>[number]): void {
    const s = this.state;
    if (section.section?.title) {
      text(s.target, s.ledger, {
        text: section.section.title, x: s.pageX + s.pad, y: s.cursorY, width: s.innerW,
        color: this.textColor('text'), size: s.tokens.font.size.base, family: s.tokens.font.family,
        weight: s.tokens.font.weight.bold, role: 'title', background: s.pageBackdrop,
      });
      s.cursorY += Math.max(SECTION_TITLE_H, Math.ceil(s.tokens.font.size.base * 1.2) + 10);
    }
    if (section.section?.subtitle) {
      text(s.target, s.ledger, {
        text: section.section.subtitle, x: s.pageX + s.pad, y: s.cursorY - (section.section.title ? 8 : 0),
        width: s.innerW, color: this.textColor('textMuted'), size: s.tokens.font.size.small,
        family: s.tokens.font.family, weight: s.tokens.font.weight.normal, role: 'subtitle', background: s.pageBackdrop,
      });
      s.cursorY += Math.max(SECTION_SUBTITLE_H, Math.ceil(s.tokens.font.size.small * 1.2) + 4);
    }
  }

  private paintSectionCards(section: ReturnType<typeof resolveDashboardSections>[number]): void {
    const s = this.state;
    const cols = this.effectiveCols(s.innerW, Math.max(1, section.cols));
    const colW = (s.innerW - s.gap * (cols - 1)) / cols;
    const cells = placeViews(section.views, Math.max(1, section.cols), s.layout.preset, { columns: cols, width: s.innerW });
    const painted: GridSlot[] = [];
    let maxBottom = s.cursorY;
    for (const cell of cells) {
      this.recordPlacement(cell);
      if (cell.hidden) continue;
      const slot = { x: cell.x!, y: cell.y!, w: cell.w, h: cell.h };
      const overlapsPaintedCard = painted.some((other) => overlapsSlot(slot, other));
      painted.push(slot);
      const cx = s.pageX + s.pad + (slot.x - 1) * (colW + s.gap);
      const cy = s.cursorY + (slot.y - 1) * (section.rowHeight + s.gap);
      const cw = cell.w * colW + (cell.w - 1) * s.gap;
      const ch = cell.h * section.rowHeight + (cell.h - 1) * s.gap;
      this.renderCard(cell.view, cx, cy, cw, ch, overlapsPaintedCard);
      maxBottom = Math.max(maxBottom, cy + ch);
    }
    s.naturalBottom = Math.max(s.naturalBottom, maxBottom);
    s.cursorY = maxBottom + s.gap;
  }

  private recordPlacement(cell: ReturnType<typeof placeViews>[number]): void {
    if (!cell.placement) return;
    this.state.diagnostics.push({
      ...cell.placement,
      severity: 'warning',
      viewId: cell.view.id,
      path: `/views/${this.state.viewIndices.get(cell.view.id)}`,
    });
  }

  private renderCard(cell: WiredView, cx: number, cy: number, cw: number, ch: number, overlapsPaintedCard: boolean): void {
    const s = this.state;
    s.naturalRight = Math.max(s.naturalRight, cx + cw + s.pad);
    s.naturalBottom = Math.max(s.naturalBottom, cy + ch);
    if (!this.charts) return;
    const metrics = cardMetrics(cell, cardStyle(cell, s.spec), s.pageBackground, s.pageBackdrop, overlapsPaintedCard);
    this.paintCardChrome(cell, { cx, cy, cw, ch, overlapsPaintedCard }, metrics);
    this.renderCardContent(cell, { cx, cy, cw, ch, overlapsPaintedCard }, metrics);
  }

  private paintCardChrome(cell: WiredView, box: CardBox, metrics: CardMetrics): void {
    const { ctx } = this.state;
    const { tokens } = metrics.style;
    const { cx, cy, cw, ch } = box;
    ctx.save();
    if (cell.background || metrics.framed) {
      // A canvas can't fill with a CSS gradient or image.
      ctx.fillStyle = cell.background && parseColor(cell.background) ? cell.background : tokens.color.surface;
      ctx.fillRect(cx, cy, cw, ch);
    }
    if (metrics.framed) {
      ctx.strokeStyle = tokens.color.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(cx, cy, cw, ch);
    }
    if (cell.accent) {
      ctx.fillStyle = cell.accent;
      ctx.fillRect(cx, cy, ACCENT_W, ch);
    }
    this.paintCardLabels(cell, box, metrics);
    ctx.restore();
  }

  private paintCardLabels(cell: WiredView, box: CardBox, metrics: CardMetrics): void {
    const s = this.state;
    const { tokens, theme } = metrics.style;
    const colorOf = (key: 'text' | 'textMuted'): string => chromeTextColor(tokens, theme, key, metrics.cardBackdrop);
    if (cell.title) text(s.target, s.ledger, {
      text: cell.title, x: box.cx + tokens.spacing.md, y: box.cy + tokens.spacing.sm,
      width: Math.max(1, box.cw - tokens.spacing.md * 2), color: colorOf('text'),
      size: tokens.font.size.base, family: tokens.font.family, weight: tokens.font.weight.medium,
      role: 'title', path: `/views/${s.viewIndices.get(cell.id)}/title`, background: metrics.cardBackdrop,
    });
    if (cell.subtitle) text(s.target, s.ledger, {
      text: cell.subtitle, x: box.cx + tokens.spacing.md,
      y: box.cy + tokens.spacing.sm + (cell.title ? metrics.cardTitleHeight : 0),
      width: Math.max(1, box.cw - tokens.spacing.md * 2), color: colorOf('textMuted'),
      size: tokens.font.size.small, family: tokens.font.family, weight: tokens.font.weight.normal,
      role: 'subtitle', path: `/views/${s.viewIndices.get(cell.id)}/subtitle`, background: metrics.cardBackdrop,
    });
  }

  private renderCardContent(cell: WiredView, box: CardBox, metrics: CardMetrics): void {
    const s = this.state;
    const contentX = box.cx + metrics.inset;
    const contentY = box.cy + metrics.headerH + metrics.inset;
    const contentW = box.cw - metrics.inset * 2;
    const contentH = box.ch - metrics.headerH - metrics.inset * 2;
    const viewSpec = inheritInto(cell, s.spec);
    s.ctx.save();
    s.ctx.translate(contentX, contentY);
    s.ctx.beginPath();
    s.ctx.rect(0, 0, contentW, contentH);
    s.ctx.clip();
    try {
      if (contentW <= 1 || contentH <= 1) this.pushEmptyView(cell, contentW, contentH);
      else this.renderVisibleCard(cell, viewSpec, box, metrics, { contentX, contentY, contentW, contentH });
    } catch (error) {
      this.pushRenderError(cell, error);
    }
    s.ctx.restore();
  }

  private renderVisibleCard(
    cell: WiredView,
    viewSpec: ChartSpec,
    box: CardBox,
    metrics: CardMetrics,
    content: { contentX: number; contentY: number; contentW: number; contentH: number },
  ): void {
    const s = this.state;
    // Headless output is a finite bitmap rather than a scrollable page.
    // Render each child at its natural card size, then report any viewport clipping.
    const pageClip = s.target.clip ?? { x: 0, y: 0, width: s.target.width, height: s.target.height };
    const left = Math.max(content.contentX, pageClip.x);
    const top = Math.max(content.contentY, pageClip.y);
    const right = Math.min(content.contentX + content.contentW, pageClip.x + pageClip.width);
    const bottom = Math.min(content.contentY + content.contentH, pageClip.y + pageClip.height);
    const clip = { x: left - content.contentX, y: top - content.contentY, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
    const r = renderChartToContext({ marks: s.ctx, interaction: s.target.interaction, width: content.contentW, height: content.contentH,
      clip, store: s.store, frame: metrics.framed }, viewSpec, this.charts!, this.drawDebug);
    s.reports.push({ id: cell.id, index: s.viewIndices.get(cell.id)!, report: r });
    this.recordClippedCard(cell, box, content, pageClip, clip);
  }

  private recordClippedCard(
    cell: WiredView,
    box: CardBox,
    content: { contentX: number; contentY: number; contentW: number; contentH: number },
    pageClip: { x: number; y: number; width: number; height: number },
    clip: { x: number; y: number; width: number; height: number },
  ): void {
    const visibleCardWidth = Math.max(0, Math.min(box.cx + box.cw, pageClip.x + pageClip.width) - Math.max(box.cx, pageClip.x));
    const visibleCardHeight = Math.max(0, Math.min(box.cy + box.ch, pageClip.y + pageClip.height) - Math.max(box.cy, pageClip.y));
    if (visibleCardWidth + 1e-6 >= box.cw && visibleCardHeight + 1e-6 >= box.ch) return;
    this.state.clippedViews.push({
      code: 'view-clipped', severity: 'warning', viewId: cell.id, path: `/views/${this.state.viewIndices.get(cell.id)}`,
      message: `View "${cell.id}" is clipped by the ${Math.round(pageClip.width)}×${Math.round(pageClip.height)}px static viewport; unlike the browser, this output cannot scroll.`,
      details: {
        viewId: cell.id, visibleWidth: clip.width, visibleHeight: clip.height, visibleCardWidth, visibleCardHeight,
        viewBounds: { x: box.cx, y: box.cy, width: box.cw, height: box.ch },
        contentBounds: { x: content.contentX, y: content.contentY, width: content.contentW, height: content.contentH },
        viewport: { ...pageClip },
      },
      action: { kind: 'presentation', safety: 'default-only', paths: ['/dimensions'] },
    });
  }

  private pushEmptyView(cell: WiredView, contentW: number, contentH: number): void {
    this.state.diagnostics.push({
      code: 'empty-view', severity: 'error',
      message: `View "${cell.id}" collapsed to ${Math.round(contentW)}×${Math.round(contentH)}px.`,
      details: { viewId: cell.id, viewType: cell.spec.type }, viewId: cell.id,
      path: `/views/${this.state.viewIndices.get(cell.id)}`,
    });
  }

  private pushRenderError(cell: WiredView, error: unknown): void {
    this.state.diagnostics.push({
      code: 'view-render-error', severity: 'error',
      message: `View "${cell.id}" failed to render: ${(error as Error)?.message ?? String(error)}`,
      details: { viewId: cell.id, viewType: cell.spec.type }, viewId: cell.id,
      path: `/views/${this.state.viewIndices.get(cell.id)}`,
    });
  }

  private effectiveCols(width: number, cols: number): number {
    for (const bp of this.breakpoints) if (width <= bp.maxWidth) return Math.max(1, Math.min(bp.cols, cols));
    return cols;
  }

  private neededSize(): Size {
    const { naturalRight, naturalBottom, pad } = this.state;
    return { width: Math.ceil(naturalRight), height: Math.ceil(naturalBottom + pad) };
  }

  private appendClippedDiagnostics(): void {
    const s = this.state;
    const neededSize = this.neededSize();
    for (const finding of s.clippedViews) s.diagnostics.push({
      ...finding,
      message: `${finding.message} The resolved layout needs ${neededSize.width}×${neededSize.height}px at the current layout width.`,
      details: { ...finding.details, neededSize },
    });
  }
}

function createState(target: HeadlessTarget, spec: DashboardSpec): HeadlessDashboardState {
  const tokens = resolveTheme(spec.theme);
  const layout = resolveDashboardLayout(spec.layout);
  const gap = layout.gap;
  const pad = layout.padding ?? Math.round(gap * 1.4);
  const pageW = layout.maxWidth ? Math.min(target.width, layout.maxWidth) : target.width;
  const pageX = Math.max(0, (target.width - pageW) / 2);
  const pageBackground = spec.background ?? tokens.color.background;
  const cursorY = pad;
  return {
    target, spec, ctx: target.marks, tokens, layout, gap, pad, pageW, pageX,
    innerW: Math.max(1, pageW - pad * 2), ledger: new LabelLedger(), diagnostics: [], reports: [], clippedViews: [],
    viewIndices: new Map(spec.views.map((view, i) => [view.id, i])), pageBackground,
    pageBackdrop: opaqueBackground(pageBackground) ?? pageBackground,
    store: target.store ?? createSelectionStore(), cursorY, naturalRight: target.width, naturalBottom: cursorY,
  };
}

/** Compose a dashboard spec of the given chart types onto a single canvas context. */
export function renderDashboardToContextImpl(
  target: HeadlessTarget, spec: DashboardSpec, charts: ChartSet, drawDebug?: typeof drawDebugCanvas,
): DashboardRenderReport {
  return withTextMeasurement(() => new HeadlessDashboardPainter(createState(target, withSharedRows(spec)), charts, drawDebug).run(), target.marks);
}

/** The height a page needs at this width to show every view in full. */
export function dashboardHeight(spec: DashboardSpec, width: number): number {
  // Only the filter bar's chips depend on the rows.
  const page = spec.filterBar ? withSharedRows(spec) : spec;
  const marks = new SvgContext(width, 1) as unknown as CanvasRenderingContext2D;
  return withTextMeasurement(() => new HeadlessDashboardPainter(createState({ marks, width, height: 1 }, page)).measure().height);
}
