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
import { buildRenderReport, type RenderDiagnostic, type RenderReport } from './report';
import type { HeadlessTarget } from './headless';
import { resolveTheme } from '../theme';
import { fitLabel, labelBox, LabelLedger, recordLabel, type LabelRole } from '../render/labelLedger';
import { paintCanvasText } from '../render/overlayText';
import { fontString } from '../render/text';
import {
  resolveDashboardLayout,
  resolveDashboardSections,
  placeViews,
  inheritInto,
  type WiredView,
} from './dashboard';
import { wireViews } from './wire';
import { renderToContext } from './headless';

const HEADER_H = 44;
const SECTION_TITLE_H = 26;
const SECTION_SUBTITLE_H = 18;
const CARD_HEADER_TITLE_H = 22;
const CARD_HEADER_SUBTITLE_H = 18;
const ACCENT_W = 5;
const DEFAULT_BREAKPOINTS: { maxWidth: number; cols: number }[] = [
  { maxWidth: 600, cols: 1 },
  { maxWidth: 960, cols: 6 },
];

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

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
    weight?: number | string;
    role: LabelRole;
    align?: 'left' | 'center' | 'right';
  },
): void {
  const font = fontString(opts.size, resolveTheme(undefined).font.family, opts.weight ?? 400);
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
  });
}

function childDiagnostic(view: DashboardView, diagnostic: RenderDiagnostic): RenderDiagnostic {
  return {
    ...diagnostic,
    message: `View "${view.id}": ${diagnostic.message}`,
    details: { ...(diagnostic.details ?? {}), viewId: view.id, viewType: view.spec.type },
  };
}

/** Compose a dashboard spec onto a single canvas context. */
export function renderDashboardToContext(target: HeadlessTarget, spec: DashboardSpec): RenderReport {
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

  const titleText = typeof spec.title === 'string' ? spec.title : spec.title?.text;
  let cursorY = pad;
  if (titleText || spec.subtitle) {
    ctx.save();
    ctx.fillStyle = tokens.color.accent;
    ctx.fillRect(pageX + pad, cursorY + 2, ACCENT_W, 30);
    if (titleText) {
      text(target, ledger, {
        text: titleText,
        x: pageX + pad + 14,
        y: cursorY + 2,
        width: Math.max(1, innerW - 14),
        color: tokens.color.text,
        size: tokens.font.size.title,
        weight: tokens.font.weight.bold,
        role: 'title',
      });
    }
    if (spec.subtitle) {
      text(target, ledger, {
        text: spec.subtitle,
        x: pageX + pad + 14,
        y: cursorY + 24,
        width: Math.max(1, innerW - 14),
        color: tokens.color.textMuted,
        size: tokens.font.size.small,
        weight: tokens.font.weight.normal,
        role: 'subtitle',
      });
    }
    ctx.restore();
    cursorY += HEADER_H;
  }

  const wired = wireViews(spec.views as DashboardView[], spec.interactions ?? 'auto') as WiredView[];
  const sections = resolveDashboardSections(wired, layout);

  let markCount = 0;
  let allOk = true;
  let views = 0;

  for (const section of sections) {
    if (section.collapsed) continue;
    if (section.section?.title) {
      text(target, ledger, {
        text: section.section.title,
        x: pageX + pad,
        y: cursorY,
        width: innerW,
        color: tokens.color.text,
        size: tokens.font.size.base,
        weight: tokens.font.weight.bold,
        role: 'title',
      });
      cursorY += SECTION_TITLE_H;
    }
    if (section.section?.subtitle) {
      text(target, ledger, {
        text: section.section.subtitle,
        x: pageX + pad,
        y: cursorY - 8,
        width: innerW,
        color: tokens.color.textMuted,
        size: tokens.font.size.small,
        weight: tokens.font.weight.normal,
        role: 'subtitle',
      });
      cursorY += SECTION_SUBTITLE_H;
    }
    const baseCols = Math.max(1, section.cols);
    const cols = effectiveCols(innerW, baseCols);
    const colW = (innerW - gap * (cols - 1)) / cols;
    const cells = placeViews(section.views, baseCols, layout.preset);
    // The browser relies on CSS grid auto-flow for `auto`; here we pack cells
    // left-to-right, wrapping at `cols`, so unplaced views don't stack at origin.
    const flow = { x: 1, y: 1, rowH: 0 };
    let maxBottom = cursorY;
    for (const cell of cells) {
      const scaledW = clamp(Math.round((cell.w * cols) / baseCols), 1, cols);
      const fullWidth = cols === baseCols;
      let gx = fullWidth ? cell.x : undefined;
      let gy = fullWidth ? cell.y : undefined;
      if (gx == null || gy == null) {
        if (flow.x + scaledW - 1 > cols) {
          flow.x = 1;
          flow.y += Math.max(1, flow.rowH);
          flow.rowH = 0;
        }
        gx = flow.x;
        gy = flow.y;
        flow.x += scaledW;
        flow.rowH = Math.max(flow.rowH, cell.h);
      }
      const cx = pageX + pad + (gx - 1) * (colW + gap);
      const cy = cursorY + (gy - 1) * (section.rowHeight + gap);
      const cw = scaledW * colW + (scaledW - 1) * gap;
      const ch = cell.h * section.rowHeight + (cell.h - 1) * gap;
      const framed = cell.view.frame ?? true;
      const hasHeader = !!(cell.view.title || cell.view.subtitle);
      const inset = cell.view.padding === 'none' ? 0 : tokens.spacing.sm;
      const headerH = hasHeader
        ? tokens.spacing.sm +
          (cell.view.title ? CARD_HEADER_TITLE_H : 0) +
          (cell.view.subtitle ? CARD_HEADER_SUBTITLE_H : 0) +
          tokens.spacing.xs
        : 0;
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
          color: tokens.color.text,
          size: tokens.font.size.base,
          weight: tokens.font.weight.medium,
          role: 'title',
        });
      }
      if (cell.view.subtitle) {
        text(target, ledger, {
          text: cell.view.subtitle,
          x: cx + tokens.spacing.md,
          y: cy + tokens.spacing.sm + (cell.view.title ? CARD_HEADER_TITLE_H : 0),
          width: Math.max(1, cw - tokens.spacing.md * 2),
          color: tokens.color.textMuted,
          size: tokens.font.size.small,
          weight: tokens.font.weight.normal,
          role: 'subtitle',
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
          });
          allOk = false;
        } else {
          const r = renderToContext({ marks: ctx, interaction: target.interaction, width: contentW, height: contentH }, viewSpec);
          markCount += r.markCount;
          diagnostics.push(...r.diagnostics.map((d) => childDiagnostic(cell.view, d)));
          if (!r.ok) allOk = false;
        }
        views++;
      } catch (error) {
        diagnostics.push({
          code: 'view-render-error',
          severity: 'error',
          message: `View "${cell.view.id}" failed to render: ${(error as Error)?.message ?? String(error)}`,
          details: { viewId: cell.view.id, viewType: cell.view.spec.type },
        });
        allOk = false;
      }
      ctx.restore();
      maxBottom = Math.max(maxBottom, cy + ch);
    }
    cursorY = maxBottom + gap;
  }

  const chromeReport = buildRenderReport({
    type: 'kpi',
    spec: { type: 'kpi', value: 1, theme: spec.theme, background: spec.background ?? tokens.color.background },
    data: [{ value: 1 }],
    tokens,
    size: { width: target.width, height: target.height },
    labels: ledger.records,
  });
  diagnostics.push(...chromeReport.diagnostics.map((d) => ({ ...d, message: `Dashboard chrome: ${d.message}` })));
  diagnostics.sort((a, b) => {
    const rank = { error: 0, warning: 1, info: 2 } as const;
    return rank[a.severity] - rank[b.severity];
  });

  return {
    type: 'dashboard' as RenderReport['type'],
    size: { width: target.width, height: target.height },
    markCount,
    seriesCount: views,
    colorCount: 1,
    ok: allOk && !diagnostics.some((d) => d.severity === 'error' || d.severity === 'warning'),
    diagnostics,
    summary: `Dashboard of ${views} view${views === 1 ? '' : 's'}.`,
  };
}
