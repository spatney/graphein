/**
 * Debug view — renders a spec's *internals* instead of the chart, as a diagnostic
 * aid. Opt in with `debug: true` (or a {@link DebugConfig}) on any spec.
 *
 * This is a runtime concern rather than a leaf chart renderer: it composes
 * `validateSpec` (spec) + a render report (runtime) + `summarize` (analyze) and,
 * for the live preview, a *nested* chart render. To avoid an import cycle
 * (`charts → runtime → charts`), the caller injects the `render` function via
 * {@link DebugViewDeps.renderPreview}; nothing here imports the runtime entry.
 *
 * Two surfaces:
 *   - Browser: {@link renderDebugView} builds rich HTML panels in `surface.overlay`.
 *   - Headless (`@graphein/node`): {@link drawDebugCanvas} paints a plain text
 *     fallback (there is no DOM to host the panels).
 */

import type { Surface } from '../render/surface';
import type { ChartSpec, DebugConfig, DebugSection } from '../spec/types';
import type { ThemeTokens } from '../theme';
import type { Datum, Size } from '../types';
import { createDiv, setStyle } from '../render/dom';
import { accessor, inferType } from '../util/data';
import { validateSpec, type ValidationError } from '../spec/validate';
import { summarize } from '../analyze/summarize';
import { fontString } from '../render/text';
import type { RenderReport } from './report';
import type { ChartInstance } from './render';

/** Panels shown when `debug: true` (no explicit `sections`), in layout order. */
const DEFAULT_SECTIONS: DebugSection[] = ['preview', 'summary', 'validation', 'report', 'spec', 'data'];
const DEFAULT_ROW_CAP = 50;

/** Dependencies the browser debug view needs from the runtime (injected to avoid a cycle). */
export interface DebugViewDeps {
  /**
   * Mount the *real* chart (the spec with debug turned off) into `host` and return
   * the instance. The caller supplies the runtime `render`; this module never
   * imports it, keeping the module graph acyclic.
   */
  renderPreview: (host: HTMLElement, spec: ChartSpec) => ChartInstance;
}

export interface DebugViewResult {
  /** The mounted live-preview instance, or null when the preview panel is disabled/failed. */
  preview: ChartInstance | null;
  /** Report describing the *underlying* chart (from the preview when available). */
  report: RenderReport;
}

function resolveConfig(debug: boolean | DebugConfig | undefined): { sections: DebugSection[]; rowCap: number } {
  const cfg: DebugConfig = typeof debug === 'object' && debug != null ? debug : {};
  const sections = cfg.sections && cfg.sections.length ? cfg.sections : DEFAULT_SECTIONS;
  const rowCap = cfg.rows != null && Number.isFinite(cfg.rows) ? Math.max(0, Math.floor(cfg.rows)) : DEFAULT_ROW_CAP;
  return { sections, rowCap };
}

function specTitle(spec: ChartSpec): string | undefined {
  const t = spec.title;
  if (typeof t === 'string') return t;
  if (t && typeof t === 'object') return t.text;
  return undefined;
}

function cellText(v: unknown): string {
  if (v == null) return '';
  if (v instanceof Date) return v.toISOString();
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** Escape HTML then wrap JSON tokens in inline-colored spans (zero-dependency highlighter). */
function highlightJson(json: string, tokens: ThemeTokens): string {
  const esc = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const syn = tokens.dark
    ? { key: '#7dd3fc', string: '#86efac', number: '#fca5a5', keyword: '#c4b5fd' }
    : { key: '#0369a1', string: '#15803d', number: '#b91c1c', keyword: '#7c3aed' };
  return esc.replace(
    /("(?:\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(?:true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,
    (match) => {
      let color = syn.number;
      if (match[0] === '"') color = /:\s*$/.test(match) ? syn.key : syn.string;
      else if (match === 'true' || match === 'false' || match === 'null') color = syn.keyword;
      return `<span style="color:${color}">${match}</span>`;
    },
  );
}

/** The spec as displayed in the JSON panel: the big `data` array is summarized away. */
function specForDisplay(spec: ChartSpec): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...spec };
  if (Array.isArray(spec.data)) copy.data = `[… ${spec.data.length} rows — see the Data panel]`;
  return copy;
}

/** A collapsible bordered card with a header. Clicking the header toggles the body. */
function makePanel(title: string, tokens: ThemeTokens): { card: HTMLDivElement; body: HTMLDivElement } {
  const card = createDiv('graphein-debug-panel', {
    border: `1px solid ${tokens.color.border}`,
    borderRadius: `${tokens.radius.md}px`,
    background: tokens.color.surface,
    overflow: 'hidden',
    marginBottom: `${tokens.spacing.sm}px`,
  });
  const header = createDiv('graphein-debug-panel-header', {
    display: 'flex',
    alignItems: 'center',
    gap: `${tokens.spacing.xs}px`,
    padding: `${tokens.spacing.xs}px ${tokens.spacing.sm}px`,
    font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.bold),
    color: tokens.color.textMuted,
    cursor: 'pointer',
    userSelect: 'none',
    borderBottom: `1px solid ${tokens.color.border}`,
  });
  const caret = document.createElement('span');
  caret.textContent = '▾';
  const label = document.createElement('span');
  label.textContent = title;
  header.append(caret, label);
  const body = createDiv('graphein-debug-panel-body', {
    padding: `${tokens.spacing.sm}px`,
    color: tokens.color.text,
    font: fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal),
  });
  header.addEventListener('click', () => {
    const collapsed = body.style.display === 'none';
    body.style.display = collapsed ? '' : 'none';
    caret.textContent = collapsed ? '▾' : '▸';
  });
  card.append(header, body);
  return { card, body };
}

function monoStyle(tokens: ThemeTokens): Partial<CSSStyleDeclaration> {
  return {
    margin: '0',
    whiteSpace: 'pre',
    overflow: 'auto',
    maxHeight: '320px',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: `${tokens.font.size.small}px`,
    lineHeight: '1.5',
  };
}

function buildPreviewPanel(
  spec: ChartSpec,
  tokens: ThemeTokens,
  deps: DebugViewDeps,
): { card: HTMLDivElement; preview: ChartInstance | null; report: RenderReport | null } {
  const { card, body } = makePanel('Live preview', tokens);
  const host = createDiv('graphein-debug-preview', { position: 'relative', width: '100%', height: '260px' });
  body.appendChild(host);
  let preview: ChartInstance | null = null;
  let report: RenderReport | null = null;
  try {
    // Render the real chart with debug off (prevents recursion) and animation off
    // (so it doesn't re-animate on every debug redraw / resize).
    preview = deps.renderPreview(host, { ...spec, debug: false, animation: false } as ChartSpec);
    report = preview.report();
  } catch (e) {
    body.replaceChildren();
    const msg = createDiv(undefined, { color: tokens.color.negative, whiteSpace: 'pre-wrap' });
    msg.textContent = `Preview failed to render:\n${e instanceof Error ? e.message : String(e)}`;
    body.appendChild(msg);
  }
  return { card, preview, report };
}

function computeUnderlyingReport(
  spec: ChartSpec,
  deps: DebugViewDeps,
): RenderReport | null {
  const host = document.createElement('div');
  const dims = spec.dimensions;
  setStyle(host, {
    position: 'absolute',
    left: '-10000px',
    top: '-10000px',
    width: `${dims?.width ?? 640}px`,
    height: `${dims?.height ?? 400}px`,
    visibility: 'hidden',
    pointerEvents: 'none',
  });
  document.body.appendChild(host);
  let instance: ChartInstance | null = null;
  try {
    instance = deps.renderPreview(host, { ...spec, debug: false, animation: false } as ChartSpec);
    return instance.report();
  } catch {
    return null;
  } finally {
    instance?.destroy();
    host.remove();
  }
}

function buildSummaryPanel(spec: ChartSpec, tokens: ThemeTokens): HTMLDivElement {
  const { card, body } = makePanel('Summary', tokens);
  let text = '';
  try {
    text = summarize(spec);
  } catch {
    text = '';
  }
  body.textContent = text || '— (no summary for this chart type)';
  if (!text) setStyle(body, { color: tokens.color.textMuted });
  return card;
}

function diagnosticRow(
  path: string,
  message: string,
  color: string,
  tokens: ThemeTokens,
): HTMLDivElement {
  const row = createDiv(undefined, { display: 'flex', gap: `${tokens.spacing.xs}px`, padding: '2px 0' });
  const key = document.createElement('code');
  key.textContent = path;
  setStyle(key, { color, fontWeight: String(tokens.font.weight.bold), flex: '0 0 auto' });
  const msg = document.createElement('span');
  msg.textContent = message;
  setStyle(msg, { color: tokens.color.text });
  row.append(key, msg);
  return row;
}

function buildValidationPanel(spec: ChartSpec, tokens: ThemeTokens): HTMLDivElement {
  const { card, body } = makePanel('Validation', tokens);
  const result = validateSpec(spec);
  if (result.valid && result.warnings.length === 0) {
    body.textContent = '✓ Valid — no errors or warnings';
    setStyle(body, { color: tokens.color.positive });
    return card;
  }
  const add = (items: ValidationError[], color: string, prefix: string) => {
    for (const item of items) {
      const tag = item.rule ? `${prefix} ${item.rule}` : prefix;
      body.appendChild(diagnosticRow(item.path ? `${tag} @ ${item.path}` : tag, item.message, color, tokens));
    }
  };
  add(result.errors, tokens.color.negative, 'error');
  add(result.warnings, tokens.dark ? '#fbbf24' : '#b45309', 'warn');
  return card;
}

function buildReportPanel(report: RenderReport | null, tokens: ThemeTokens): HTMLDivElement {
  const { card, body } = makePanel('Render report', tokens);
  if (!report) {
    body.textContent = '— (no report available)';
    setStyle(body, { color: tokens.color.textMuted });
    return card;
  }
  const stats = createDiv(undefined, { marginBottom: `${tokens.spacing.xs}px` });
  const ok = report.ok ? '✓ ok' : '✗ issues';
  stats.textContent =
    `${ok} · ${report.type} · ${Math.round(report.size.width)}×${Math.round(report.size.height)}px · ` +
    `marks ${report.markCount} · series ${report.seriesCount} · colors ${report.colorCount}`;
  setStyle(stats, { color: report.ok ? tokens.color.positive : tokens.color.negative });
  body.appendChild(stats);
  for (const d of report.diagnostics) {
    const color =
      d.severity === 'error' ? tokens.color.negative : d.severity === 'warning' ? (tokens.dark ? '#fbbf24' : '#b45309') : tokens.color.textMuted;
    body.appendChild(diagnosticRow(d.code, d.message, color, tokens));
  }
  return card;
}

function buildSpecPanel(spec: ChartSpec, tokens: ThemeTokens): HTMLDivElement {
  const { card, body } = makePanel('Spec', tokens);
  const pre = document.createElement('pre');
  setStyle(pre, monoStyle(tokens));
  pre.innerHTML = highlightJson(JSON.stringify(specForDisplay(spec), null, 2), tokens);
  body.appendChild(pre);
  return card;
}

function buildDataPanel(spec: ChartSpec, tokens: ThemeTokens, rowCap: number): HTMLDivElement {
  const { card, body } = makePanel('Data', tokens);
  const data: Datum[] = Array.isArray(spec.data) ? spec.data : [];
  if (data.length === 0) {
    body.textContent = '— (no data)';
    setStyle(body, { color: tokens.color.textMuted });
    return card;
  }
  const columns = Object.keys(data[0] ?? {});
  const types = new Map(columns.map((c) => [c, inferType(data, c)]));
  const reads = new Map(columns.map((c) => [c, accessor(c)]));

  const scroll = createDiv(undefined, { overflow: 'auto', maxHeight: '320px' });
  const table = document.createElement('table');
  setStyle(table, {
    borderCollapse: 'collapse',
    width: '100%',
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    fontSize: `${tokens.font.size.small}px`,
  });
  const thead = document.createElement('thead');
  const htr = document.createElement('tr');
  for (const c of columns) {
    const th = document.createElement('th');
    setStyle(th, {
      textAlign: 'left',
      padding: '3px 8px',
      borderBottom: `1px solid ${tokens.color.border}`,
      color: tokens.color.text,
      whiteSpace: 'nowrap',
      position: 'sticky',
      top: '0',
      background: tokens.color.surface,
    });
    const name = document.createElement('div');
    name.textContent = c;
    const type = document.createElement('div');
    type.textContent = types.get(c) ?? 'nominal';
    setStyle(type, { color: tokens.color.textMuted, fontWeight: '400', fontSize: `${tokens.font.size.tiny}px` });
    th.append(name, type);
    htr.appendChild(th);
  }
  thead.appendChild(htr);
  table.appendChild(thead);

  const tbody = document.createElement('tbody');
  const shown = Math.min(data.length, rowCap);
  for (let i = 0; i < shown; i++) {
    const tr = document.createElement('tr');
    for (const c of columns) {
      const td = document.createElement('td');
      setStyle(td, { padding: '3px 8px', borderBottom: `1px solid ${tokens.color.border}`, color: tokens.color.text, whiteSpace: 'nowrap' });
      td.textContent = cellText(reads.get(c)!(data[i]));
      tr.appendChild(td);
    }
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  scroll.appendChild(table);
  body.appendChild(scroll);

  const footer = createDiv(undefined, { marginTop: `${tokens.spacing.xs}px`, color: tokens.color.textMuted });
  footer.textContent =
    `${data.length} row${data.length === 1 ? '' : 's'} × ${columns.length} column${columns.length === 1 ? '' : 's'}` +
    (shown < data.length ? ` (showing first ${shown})` : '');
  body.appendChild(footer);
  return card;
}

/**
 * Build the browser debug view into `surface.overlay` and mount the live preview.
 * Returns the preview instance (for lifecycle management by the caller) and the
 * report describing the underlying chart.
 */
export function renderDebugView(
  surface: Surface,
  spec: ChartSpec,
  tokens: ThemeTokens,
  size: Size,
  deps: DebugViewDeps,
): DebugViewResult {
  const { sections, rowCap } = resolveConfig(spec.debug);
  const want = (s: DebugSection) => sections.includes(s);

  const host = createDiv('graphein-debug', {
    position: 'absolute',
    inset: '0',
    width: '100%',
    height: '100%',
    boxSizing: 'border-box',
    overflow: 'auto',
    padding: `${tokens.spacing.md}px`,
    background: tokens.color.background,
    color: tokens.color.text,
    font: fontString(tokens.font.size.base, tokens.font.family, tokens.font.weight.normal),
    pointerEvents: 'auto',
  });

  // Header: a "DEBUG" badge + the (preserved) chart type + optional title.
  const header = createDiv(undefined, {
    display: 'flex',
    alignItems: 'center',
    gap: `${tokens.spacing.sm}px`,
    marginBottom: `${tokens.spacing.sm}px`,
  });
  const badge = document.createElement('span');
  badge.textContent = 'DEBUG';
  setStyle(badge, {
    background: tokens.color.accent,
    color: '#ffffff',
    borderRadius: `${tokens.radius.sm}px`,
    padding: '2px 6px',
    font: fontString(tokens.font.size.tiny, tokens.font.family, tokens.font.weight.bold),
    letterSpacing: '0.06em',
  });
  const typeLabel = document.createElement('span');
  typeLabel.textContent = spec.type;
  setStyle(typeLabel, { fontWeight: String(tokens.font.weight.bold) });
  header.append(badge, typeLabel);
  const title = specTitle(spec);
  if (title) {
    const t = document.createElement('span');
    t.textContent = title;
    setStyle(t, { color: tokens.color.textMuted });
    header.appendChild(t);
  }
  host.appendChild(header);

  // Two responsive columns: preview/diagnostics on the left, spec/data on the right.
  const body = createDiv(undefined, { display: 'flex', flexWrap: 'wrap', gap: `${tokens.spacing.md}px`, alignItems: 'flex-start' });
  const left = createDiv(undefined, { flex: '1 1 320px', minWidth: '0' });
  const right = createDiv(undefined, { flex: '1 1 320px', minWidth: '0' });
  body.append(left, right);
  host.appendChild(body);

  let preview: ChartInstance | null = null;
  let previewReport: RenderReport | null = null;
  if (want('preview')) {
    const p = buildPreviewPanel(spec, tokens, deps);
    left.appendChild(p.card);
    preview = p.preview;
    previewReport = p.report;
  } else {
    previewReport = computeUnderlyingReport(spec, deps);
  }
  if (want('summary')) left.appendChild(buildSummaryPanel(spec, tokens));
  if (want('validation')) left.appendChild(buildValidationPanel(spec, tokens));
  if (want('report')) left.appendChild(buildReportPanel(previewReport, tokens));
  if (want('spec')) right.appendChild(buildSpecPanel(spec, tokens));
  if (want('data')) right.appendChild(buildDataPanel(spec, tokens, rowCap));

  surface.overlay.appendChild(host);

  const report: RenderReport = previewReport ?? {
    type: spec.type,
    size,
    markCount: 0,
    seriesCount: 0,
    colorCount: 0,
    ok: true,
    diagnostics: [],
  };
  return { preview, report };
}

/**
 * Headless fallback: paint a plain-text dump (type, validation summary, and the
 * pretty spec JSON) onto the canvas. There is no DOM to host the rich panels.
 */
export function drawDebugCanvas(surface: Surface, spec: ChartSpec, tokens: ThemeTokens, size: Size): void {
  const ctx = surface.marks.ctx;
  const pad = tokens.spacing.md;
  const lineH = tokens.font.size.small * 1.5;
  let y = pad + tokens.font.size.large;

  ctx.save();
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = tokens.color.text;
  ctx.font = fontString(tokens.font.size.large, tokens.font.family, tokens.font.weight.bold);
  ctx.fillText(`DEBUG · ${spec.type}`, pad, y);
  y += lineH * 1.5;

  const result = validateSpec(spec);
  const rowCount = Array.isArray(spec.data) ? spec.data.length : 0;
  const header = [
    `rows: ${rowCount}`,
    `errors: ${result.errors.length}`,
    `warnings: ${result.warnings.length}`,
  ].join('    ');
  ctx.fillStyle = result.valid ? tokens.color.textMuted : tokens.color.negative;
  ctx.font = fontString(tokens.font.size.small, tokens.font.family, tokens.font.weight.normal);
  ctx.fillText(header, pad, y);
  y += lineH * 1.5;

  ctx.fillStyle = tokens.color.text;
  ctx.font = fontString(
    tokens.font.size.small,
    'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    tokens.font.weight.normal,
  );
  const json = JSON.stringify(specForDisplay(spec), null, 2);
  for (const line of json.split('\n')) {
    if (y > size.height - pad) {
      ctx.fillStyle = tokens.color.textMuted;
      ctx.fillText('…', pad, y);
      break;
    }
    ctx.fillText(line, pad, y);
    y += lineH;
  }
  ctx.restore();
}
