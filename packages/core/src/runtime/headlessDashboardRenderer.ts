/**
 * Headless dashboard composition — `renderDashboardToContext`.
 *
 * Lays a dashboard's views out on the same responsive grid as the browser
 * runtime, then paints each view onto one canvas via {@link renderToContext}
 * translated into its cell. No DOM: the whole page rasterizes to a single PNG
 * server-side, and the per-view reports fold into one aggregate {@link RenderReport}.
 */

import type { DashboardSpec, DashboardView } from '../spec/dashboard';
import type { ChartSpec } from '../spec/types';
import { aggregateDashboardReports, type RenderDiagnostic, type RenderReport, type DashboardRenderReport } from './report';
import type { HeadlessTarget } from './headless';
import { resolveTheme, type ThemeInput, type ThemeTokens } from '../theme';
import { contrastRatio, parseColor, readableTextColor, rgbaToCss } from '../color';
import { fitLabel, labelBox, LabelLedger, recordLabel, type LabelRole } from '../render/labelLedger';
import { paintCanvasText } from '../render/overlayText';
import { fontString } from '../render/text';
import {
  resolveDashboardLayout,
  resolveDashboardSections,
  placeViews,
  inheritInto,
  stripCellHeight,
  type WiredView,
} from './dashboard';
import { DEFAULT_BREAKPOINTS, partitionDashboardViews } from './dashboardLayout';
import { wireViews } from './wire';
import { renderToContext } from './headless';
import { createSelectionStore } from '../interaction/store';

const HEADER_H = 44;
const SECTION_TITLE_H = 26;
const SECTION_SUBTITLE_H = 18;
const CARD_HEADER_TITLE_H = 22;
const CARD_HEADER_SUBTITLE_H = 18;
const ACCENT_W = 5;

/** Composite a translucent dashboard/card colour against an opaque backdrop when possible. */
function opaqueBackground(color: string, behind?: string): string | undefined {
  const foreground = parseColor(color);
  if (!foreground || ![foreground.r, foreground.g, foreground.b, foreground.a].every(Number.isFinite)) return undefined;
  if (foreground.a === 1) return rgbaToCss(foreground);
  const background = behind ? parseColor(behind) : null;
  if (!background || background.a !== 1 ||
    ![background.r, background.g, background.b].every(Number.isFinite)) return undefined;
  const alpha = foreground.a;
  return rgbaToCss({
    r: foreground.r * alpha + background.r * (1 - alpha),
    g: foreground.g * alpha + background.g * (1 - alpha),
    b: foreground.b * alpha + background.b * (1 - alpha),
    a: 1,
  });
}

function explicitTextColor(theme: ThemeInput | undefined, key: 'text' | 'textMuted'): boolean {
  if (typeof theme === 'string') return theme !== 'light' && theme !== 'dark';
  if (!theme) return false;
  return typeof theme.color?.[key] === 'string' ||
    (theme.base !== undefined && theme.base !== 'light' && theme.base !== 'dark');
}

/** Resolve chrome text colour, preserving explicit caller tokens even if they are low-contrast. */
function chromeTextColor(
  tokens: ThemeTokens, theme: ThemeInput | undefined, key: 'text' | 'textMuted',
  background: string, viewTheme?: ThemeInput,
): string {
  if (explicitTextColor(viewTheme, key)) return resolveTheme(viewTheme).color[key];
  const preferred = tokens.color[key];
  if (explicitTextColor(theme, key)) return preferred;
  const backdrop = parseColor(background);
  const foreground = parseColor(preferred);
  if (!backdrop || backdrop.a !== 1 || !foreground) return preferred;
  const visible = parseColor(opaqueBackground(preferred, background) ?? preferred)!;
  return contrastRatio(visible, backdrop) >= 4.5 ? preferred : rgbaToCss(readableTextColor(backdrop));
}

interface GridSlot { x: number; y: number; w: number; h: number }

function overlapsSlot(a: GridSlot, b: GridSlot): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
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

/** Compose a dashboard spec onto a single canvas context. */
export function renderDashboardToContextImpl(target: HeadlessTarget, spec: DashboardSpec): DashboardRenderReport {
  const ctx = target.marks;
  const tokens = resolveTheme(spec.theme);
  const layout = resolveDashboardLayout(spec.layout);
  const gap = layout.gap;
  const pad = layout.padding ?? Math.round(gap * 1.4);
  const pageW = layout.maxWidth ? Math.min(target.width, layout.maxWidth) : target.width;
  const pageX = Math.max(0, (target.width - pageW) / 2);
  const innerW = Math.max(1, pageW - pad * 2);
  const ledger = new LabelLedger();
  const diagnostics: RenderDiagnostic[] = [];
  const reports: NonNullable<RenderReport['views']> = [];
  const viewIndices = new Map(spec.views.map((view, i) => [view.id, i]));
  const pageBackground = spec.background ?? tokens.color.background;
  const pageBackdrop = opaqueBackground(pageBackground) ?? pageBackground;
  const textColor = (key: 'text' | 'textMuted', background = pageBackdrop, viewTheme?: ThemeInput) =>
    chromeTextColor(tokens, spec.theme, key, background, viewTheme);
  const store = target.store ?? createSelectionStore();
  // Seed dashboard/view param values for static composed views without
  // clobbering an externally shared selection store.
  for (const param of [...(spec.params ?? []), ...spec.views.flatMap((view) => view.spec.params ?? [])]) {
    if (param.value !== undefined && store.get(param.name) == null) store.set(param.name, param.value ?? null);
  }
  const breakpoints = (layout.breakpoints ?? DEFAULT_BREAKPOINTS).slice().sort((a, b) => a.maxWidth - b.maxWidth);
  const effectiveCols = (width: number, cols: number): number => {
    for (const bp of breakpoints) {
      if (width <= bp.maxWidth) return Math.max(1, Math.min(bp.cols, cols));
    }
    return cols;
  };

  ctx.save();
  ctx.fillStyle = spec.background ?? tokens.color.background;
  ctx.fillRect(0, 0, target.width, target.height);
  ctx.restore();

  // ---- Header: accent rule + title + subtitle ----------------------------
  const titleText = typeof spec.title === 'string' ? spec.title : spec.title?.text;
  let cursorY = pad;
  if (titleText || spec.subtitle) {
    const subtitleOffset = titleText ? 2 + Math.ceil(tokens.font.size.title * 1.2) + 2 : 2;
    const headerHeight = Math.max(HEADER_H, spec.subtitle
      ? subtitleOffset + Math.ceil(tokens.font.size.small * 1.2) + 4
      : 2 + Math.ceil(tokens.font.size.title * 1.2) + 4);
    ctx.save();
    ctx.fillStyle = tokens.color.accent;
    ctx.fillRect(pageX + pad, cursorY + 2, ACCENT_W, 30);
    if (titleText) {
      text(target, ledger, {
        text: titleText,
        x: pageX + pad + 14,
        y: cursorY + 2,
        width: Math.max(1, innerW - 14),
        color: textColor('text'),
        size: tokens.font.size.title,
        family: tokens.font.family,
        weight: tokens.font.weight.bold,
        role: 'title',
        path: '/title',
        background: pageBackdrop,
      });
    }
    if (spec.subtitle) {
      text(target, ledger, {
        text: spec.subtitle,
        x: pageX + pad + 14,
        y: cursorY + subtitleOffset,
        width: Math.max(1, innerW - 14),
        color: textColor('textMuted'),
        size: tokens.font.size.small,
        family: tokens.font.family,
        weight: tokens.font.weight.normal,
        role: 'subtitle',
        path: '/subtitle',
        background: pageBackdrop,
      });
    }
    ctx.restore();
    cursorY += headerHeight;
  }

  const wired = wireViews(spec.views as DashboardView[], spec.interactions ?? 'auto') as WiredView[];
  // Use the same navigator-vs-grid partition as the browser so headless output
  // cannot drift from DOM layout for compact slicers or explicitly sectioned views.
  const { stripViews, gridViews } = partitionDashboardViews(wired, layout);
  const sections = resolveDashboardSections(gridViews, layout);
  const clippedViews: RenderDiagnostic[] = [];
  let naturalRight = target.width;
  let naturalBottom = cursorY;

  const renderCard = (cell: WiredView, cx: number, cy: number, cw: number, ch: number, overlapsPaintedCard: boolean): void => {
    naturalRight = Math.max(naturalRight, cx + cw + pad);
    naturalBottom = Math.max(naturalBottom, cy + ch);
    const framed = cell.frame ?? true;
    const hasHeader = !!(cell.title || cell.subtitle);
    const inset = cell.padding === 'none' ? 0 : tokens.spacing.sm;
    const cardTitleHeight = Math.max(CARD_HEADER_TITLE_H, Math.ceil(tokens.font.size.base * 1.2) + 4);
    const cardSubtitleHeight = Math.max(CARD_HEADER_SUBTITLE_H, Math.ceil(tokens.font.size.small * 1.2) + 4);
    const headerH = hasHeader
      ? tokens.spacing.sm +
        (cell.title ? cardTitleHeight : 0) +
        (cell.subtitle ? cardSubtitleHeight : 0) +
        tokens.spacing.xs
      : 0;
    const cardBackground = cell.background ?? (framed ? tokens.color.surface : pageBackground);
    // When cards intentionally overlap, a translucent front card may sit over
    // arbitrary chart pixels; don't invent a page-backed opaque colour for its text audit.
    const cardBackdrop = opaqueBackground(cardBackground, overlapsPaintedCard ? undefined : pageBackdrop) ?? cardBackground;
    ctx.save();
    if (cell.background || framed) {
      ctx.fillStyle = cell.background ?? tokens.color.surface;
      ctx.fillRect(cx, cy, cw, ch);
    }
    if (framed) {
      ctx.strokeStyle = tokens.color.border;
      ctx.lineWidth = 1;
      ctx.strokeRect(cx, cy, cw, ch);
    }
    if (cell.accent) {
      ctx.fillStyle = cell.accent;
      ctx.fillRect(cx, cy, ACCENT_W, ch);
    }
    if (cell.title) {
      text(target, ledger, {
        text: cell.title,
        x: cx + tokens.spacing.md,
        y: cy + tokens.spacing.sm,
        width: Math.max(1, cw - tokens.spacing.md * 2),
        color: textColor('text', cardBackdrop, cell.spec.theme),
        size: tokens.font.size.base,
        family: tokens.font.family,
        weight: tokens.font.weight.medium,
        role: 'title',
        path: `/views/${viewIndices.get(cell.id)}/title`,
        background: cardBackdrop,
      });
    }
    if (cell.subtitle) {
      text(target, ledger, {
        text: cell.subtitle,
        x: cx + tokens.spacing.md,
        y: cy + tokens.spacing.sm + (cell.title ? cardTitleHeight : 0),
        width: Math.max(1, cw - tokens.spacing.md * 2),
        color: textColor('textMuted', cardBackdrop, cell.spec.theme),
        size: tokens.font.size.small,
        family: tokens.font.family,
        weight: tokens.font.weight.normal,
        role: 'subtitle',
        path: `/views/${viewIndices.get(cell.id)}/subtitle`,
        background: cardBackdrop,
      });
    }
    ctx.restore();

    const contentX = cx + inset;
    const contentY = cy + headerH + inset;
    const contentW = cw - inset * 2;
    const contentH = ch - headerH - inset * 2;
    const viewSpec = inheritInto(cell.spec, spec, tokens, hasHeader) as ChartSpec;
    ctx.save();
    ctx.translate(contentX, contentY);
    ctx.beginPath();
    ctx.rect(0, 0, contentW, contentH);
    ctx.clip();
    try {
      if (contentW <= 1 || contentH <= 1) {
        diagnostics.push({
          code: 'empty-view',
          severity: 'error',
          message: `View "${cell.id}" collapsed to ${Math.round(contentW)}×${Math.round(contentH)}px.`,
          details: { viewId: cell.id, viewType: cell.spec.type },
          viewId: cell.id,
          path: `/views/${viewIndices.get(cell.id)}`,
        });
      } else {
        // Headless output is a finite bitmap rather than a scrollable page.
        // Render each child at its natural card size, then report any viewport clipping.
        const pageClip = target.clip ?? { x: 0, y: 0, width: target.width, height: target.height };
        const left = Math.max(contentX, pageClip.x);
        const top = Math.max(contentY, pageClip.y);
        const right = Math.min(contentX + contentW, pageClip.x + pageClip.width);
        const bottom = Math.min(contentY + contentH, pageClip.y + pageClip.height);
        const clip = { x: left - contentX, y: top - contentY, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
        const visibleCardWidth = Math.max(0, Math.min(cx + cw, pageClip.x + pageClip.width) - Math.max(cx, pageClip.x));
        const visibleCardHeight = Math.max(0, Math.min(cy + ch, pageClip.y + pageClip.height) - Math.max(cy, pageClip.y));
        const r = renderToContext({ marks: ctx, interaction: target.interaction, width: contentW, height: contentH,
          clip, store, frame: framed }, viewSpec);
        reports.push({ id: cell.id, index: viewIndices.get(cell.id)!, report: r });
        if (visibleCardWidth + 1e-6 < cw || visibleCardHeight + 1e-6 < ch) clippedViews.push({
          code: 'view-clipped', severity: 'warning', viewId: cell.id,
          path: `/views/${viewIndices.get(cell.id)}`,
          message: `View "${cell.id}" is clipped by the ${Math.round(pageClip.width)}×${Math.round(pageClip.height)}px static viewport; unlike the browser, this output cannot scroll.`,
          details: {
            viewId: cell.id, visibleWidth: clip.width, visibleHeight: clip.height,
            visibleCardWidth, visibleCardHeight,
            viewBounds: { x: cx, y: cy, width: cw, height: ch },
            contentBounds: { x: contentX, y: contentY, width: contentW, height: contentH },
            viewport: { ...pageClip },
          },
          action: { kind: 'presentation', safety: 'default-only', paths: ['/dimensions'] },
        });
      }
    } catch (error) {
      diagnostics.push({
        code: 'view-render-error',
        severity: 'error',
        message: `View "${cell.id}" failed to render: ${(error as Error)?.message ?? String(error)}`,
        details: { viewId: cell.id, viewType: cell.spec.type },
        viewId: cell.id,
        path: `/views/${viewIndices.get(cell.id)}`,
      });
    }
    ctx.restore();
  };

  if (stripViews.length) {
    // ---- Navigator strip ---------------------------------------------------
    const minW = 200;
    const desiredW = Math.max(minW, 220);
    const perRow = Math.max(1, Math.floor((innerW + gap) / (desiredW + gap)));
    const cellW = (innerW - gap * (perRow - 1)) / perRow;
    let row = 0;
    let col = 0;
    let rowBottom = cursorY;
    for (const view of stripViews) {
      const h = stripCellHeight(view, layout.rowHeight);
      const x = pageX + pad + col * (cellW + gap);
      const y = cursorY + row * (h + gap);
      renderCard(view, x, y, cellW, h, false);
      rowBottom = Math.max(rowBottom, y + h);
      col += 1;
      if (col >= perRow) {
        col = 0;
        row += 1;
      }
    }
    cursorY = rowBottom + gap;
    naturalBottom = Math.max(naturalBottom, cursorY);
  }

  for (const section of sections) {
    // ---- Responsive tile grids / optional sections -------------------------
    if (section.section?.title) {
      text(target, ledger, {
        text: section.section.title,
        x: pageX + pad,
        y: cursorY,
        width: innerW,
        color: textColor('text'),
        size: tokens.font.size.base,
        family: tokens.font.family,
        weight: tokens.font.weight.bold,
        role: 'title',
        background: pageBackdrop,
      });
      cursorY += Math.max(SECTION_TITLE_H, Math.ceil(tokens.font.size.base * 1.2) + 10);
    }
    if (section.section?.subtitle) {
      text(target, ledger, {
        text: section.section.subtitle,
        x: pageX + pad,
        y: cursorY - (section.section.title ? 8 : 0),
        width: innerW,
        color: textColor('textMuted'),
        size: tokens.font.size.small,
        family: tokens.font.family,
        weight: tokens.font.weight.normal,
        role: 'subtitle',
        background: pageBackdrop,
      });
      cursorY += Math.max(SECTION_SUBTITLE_H, Math.ceil(tokens.font.size.small * 1.2) + 4);
    }
    if (section.collapsed) {
      naturalBottom = Math.max(naturalBottom, cursorY);
      cursorY += gap;
      continue;
    }
    const baseCols = Math.max(1, section.cols);
    const cols = effectiveCols(innerW, baseCols);
    const colW = (innerW - gap * (cols - 1)) / cols;
    const cells = placeViews(section.views, baseCols, layout.preset, { columns: cols, width: innerW });
    const painted: GridSlot[] = [];
    let maxBottom = cursorY;
    for (const cell of cells) {
      if (cell.placement) diagnostics.push({
        ...cell.placement,
        severity: 'warning',
        viewId: cell.view.id,
        path: `/views/${viewIndices.get(cell.view.id)}`,
      });
      if (cell.hidden) continue;
      const slot = { x: cell.x!, y: cell.y!, w: cell.w, h: cell.h };
      const overlapsPaintedCard = painted.some((other) => overlapsSlot(slot, other));
      painted.push(slot);
      const cx = pageX + pad + (slot.x - 1) * (colW + gap);
      const cy = cursorY + (slot.y - 1) * (section.rowHeight + gap);
      const cw = cell.w * colW + (cell.w - 1) * gap;
      const ch = cell.h * section.rowHeight + (cell.h - 1) * gap;
      naturalRight = Math.max(naturalRight, cx + cw + pad);
      naturalBottom = Math.max(naturalBottom, cy + ch);
      const framed = cell.view.frame ?? true;
      const hasHeader = !!(cell.view.title || cell.view.subtitle);
      const inset = cell.view.padding === 'none' ? 0 : tokens.spacing.sm;
      const cardTitleHeight = Math.max(CARD_HEADER_TITLE_H, Math.ceil(tokens.font.size.base * 1.2) + 4);
      const cardSubtitleHeight = Math.max(CARD_HEADER_SUBTITLE_H, Math.ceil(tokens.font.size.small * 1.2) + 4);
      const headerH = hasHeader
        ? tokens.spacing.sm +
          (cell.view.title ? cardTitleHeight : 0) +
          (cell.view.subtitle ? cardSubtitleHeight : 0) +
          tokens.spacing.xs
        : 0;
      const cardBackground = cell.view.background ?? (framed ? tokens.color.surface : pageBackground);
      const cardBackdrop = opaqueBackground(cardBackground, overlapsPaintedCard ? undefined : pageBackdrop) ?? cardBackground;
      ctx.save();
      if (cell.view.background || framed) {
        ctx.fillStyle = cell.view.background ?? tokens.color.surface;
        ctx.fillRect(cx, cy, cw, ch);
      }
      if (framed) {
        ctx.strokeStyle = tokens.color.border;
        ctx.lineWidth = 1;
        ctx.strokeRect(cx, cy, cw, ch);
      }
      if (cell.view.accent) {
        ctx.fillStyle = cell.view.accent;
        ctx.fillRect(cx, cy, ACCENT_W, ch);
      }
      if (cell.view.title) {
        text(target, ledger, {
          text: cell.view.title,
          x: cx + tokens.spacing.md,
          y: cy + tokens.spacing.sm,
          width: Math.max(1, cw - tokens.spacing.md * 2),
          color: textColor('text', cardBackdrop, cell.view.spec.theme),
          size: tokens.font.size.base,
          family: tokens.font.family,
          weight: tokens.font.weight.medium,
          role: 'title',
          path: `/views/${viewIndices.get(cell.view.id)}/title`,
          background: cardBackdrop,
        });
      }
      if (cell.view.subtitle) {
        text(target, ledger, {
          text: cell.view.subtitle,
          x: cx + tokens.spacing.md,
          y: cy + tokens.spacing.sm + (cell.view.title ? cardTitleHeight : 0),
          width: Math.max(1, cw - tokens.spacing.md * 2),
          color: textColor('textMuted', cardBackdrop, cell.view.spec.theme),
          size: tokens.font.size.small,
          family: tokens.font.family,
          weight: tokens.font.weight.normal,
          role: 'subtitle',
          path: `/views/${viewIndices.get(cell.view.id)}/subtitle`,
          background: cardBackdrop,
        });
      }
      ctx.restore();

      const contentX = cx + inset;
      const contentY = cy + headerH + inset;
      const contentW = cw - inset * 2;
      const contentH = ch - headerH - inset * 2;
      const viewSpec = inheritInto(cell.view.spec, spec, tokens, hasHeader) as ChartSpec;
      ctx.save();
      ctx.translate(contentX, contentY);
      ctx.beginPath();
      ctx.rect(0, 0, contentW, contentH);
      ctx.clip();
      try {
        if (contentW <= 1 || contentH <= 1) {
          diagnostics.push({
            code: 'empty-view',
            severity: 'error',
            message: `View "${cell.view.id}" collapsed to ${Math.round(contentW)}×${Math.round(contentH)}px.`,
            details: { viewId: cell.view.id, viewType: cell.view.spec.type },
            viewId: cell.view.id,
            path: `/views/${viewIndices.get(cell.view.id)}`,
          });
        } else {
          const pageClip = target.clip ?? { x: 0, y: 0, width: target.width, height: target.height };
          const left = Math.max(contentX, pageClip.x);
          const top = Math.max(contentY, pageClip.y);
          const right = Math.min(contentX + contentW, pageClip.x + pageClip.width);
          const bottom = Math.min(contentY + contentH, pageClip.y + pageClip.height);
          const clip = { x: left - contentX, y: top - contentY, width: Math.max(0, right - left), height: Math.max(0, bottom - top) };
          const visibleCardWidth = Math.max(0, Math.min(cx + cw, pageClip.x + pageClip.width) - Math.max(cx, pageClip.x));
          const visibleCardHeight = Math.max(0, Math.min(cy + ch, pageClip.y + pageClip.height) - Math.max(cy, pageClip.y));
          const r = renderToContext({ marks: ctx, interaction: target.interaction, width: contentW, height: contentH,
            clip, store, frame: framed }, viewSpec);
          reports.push({ id: cell.view.id, index: viewIndices.get(cell.view.id)!, report: r });
          if (visibleCardWidth + 1e-6 < cw || visibleCardHeight + 1e-6 < ch) clippedViews.push({
            code: 'view-clipped', severity: 'warning', viewId: cell.view.id,
            path: `/views/${viewIndices.get(cell.view.id)}`,
            message: `View "${cell.view.id}" is clipped by the ${Math.round(pageClip.width)}×${Math.round(pageClip.height)}px static viewport; unlike the browser, this output cannot scroll.`,
            details: {
              viewId: cell.view.id, visibleWidth: clip.width, visibleHeight: clip.height,
              visibleCardWidth, visibleCardHeight,
              viewBounds: { x: cx, y: cy, width: cw, height: ch },
              contentBounds: { x: contentX, y: contentY, width: contentW, height: contentH },
              viewport: { ...pageClip },
            },
            action: { kind: 'presentation', safety: 'default-only', paths: ['/dimensions'] },
          });
        }
      } catch (error) {
        diagnostics.push({
          code: 'view-render-error',
          severity: 'error',
          message: `View "${cell.view.id}" failed to render: ${(error as Error)?.message ?? String(error)}`,
          details: { viewId: cell.view.id, viewType: cell.view.spec.type },
          viewId: cell.view.id,
          path: `/views/${viewIndices.get(cell.view.id)}`,
        });
      }
      ctx.restore();
      maxBottom = Math.max(maxBottom, cy + ch);
    }
    naturalBottom = Math.max(naturalBottom, maxBottom);
    cursorY = maxBottom + gap;
  }

  const neededSize = { width: Math.ceil(naturalRight), height: Math.ceil(naturalBottom + pad) };
  for (const finding of clippedViews) diagnostics.push({
    ...finding,
    message: `${finding.message} The resolved layout needs ${neededSize.width}×${neededSize.height}px at the current layout width.`,
    details: { ...finding.details, neededSize },
  });

  return aggregateDashboardReports({
    spec, size: { width: target.width, height: target.height }, views: reports,
    labels: ledger.records, suppressedLabels: ledger.suppressed, diagnostics,
  });
}
