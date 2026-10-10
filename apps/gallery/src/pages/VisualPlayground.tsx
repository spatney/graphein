import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as RKeyboardEvent,
  type PointerEvent as RPointerEvent,
} from 'react';
import { draft, profileData, type ChartSpec, type DashboardSpec, type DraftResult, type ValidationError } from 'graphein';
import { ReportPanel } from '../components/chart/ReportPanel';
import { CodeMirrorEditor } from '../components/editor/CodeMirrorEditor';
import { CodeBlock } from '../components/ui/CodeBlock';
import { CopyButton } from '../components/ui/CopyButton';
import { Button, Card, Chip, Kicker } from '../components/ui/primitives';
import { applyChartTheme, fullSpecJson, summarizeSpecJson } from '../lib/chart';
import { takePlaygroundHandoff } from '../lib/playground';
import { buildShotRegistry, playgroundVisuals, visualCaseSpec, visualDataCases, VISUAL_SIZES } from '../lib/shot-registry';
import { useTheme } from '../state/theme';
import { GROUP_ORDER, type Variant } from './animDemos';
import type { StressMutationId } from '../../../../packages/core/src/runtime/stress.coverage';

interface EditorState {
  parseError: string | null;
  errors: ValidationError[];
  warnings: ValidationError[];
}

const CLEAN: EditorState = { parseError: null, errors: [], warnings: [] };
type RepairLevel = 'safe' | 'data';

const MIN_W = 240;
const MIN_H = 160;
const MAX_H = 1100;
const DEFAULT_H = 440;
const STEP = 24;
const VISUALS = playgroundVisuals();
const VISUAL_GROUPS = [...GROUP_ORDER, 'Controls & dashboards'];
const REGISTRY = [...buildShotRegistry().values()];
const initialSpec = () => visualCaseSpec(VISUALS[0]);

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function toDraftJson(result: DraftResult | null): string {
  if (!result) return '{\n  "status": "waiting for first draft() pass"\n}';
  const { instance: _instance, dashboardInstance: _dashboardInstance, ...rest } = result;
  return JSON.stringify({
    ...rest,
    spec: result.valid ? JSON.parse(summarizeSpecJson(result.spec as ChartSpec | DashboardSpec)) : result.spec,
    instance: result.instance ? 'ChartInstance' : undefined,
    dashboardInstance: result.dashboardInstance ? 'DashboardInstance' : undefined,
  }, null, 2);
}

function DraftStage({
  spec,
  repairLevel,
  quality,
  replayKey,
  className,
  onDraftResult,
}: {
  spec: unknown;
  repairLevel: RepairLevel;
  quality: boolean;
  replayKey: number;
  className?: string;
  onDraftResult(result: DraftResult): void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { theme, sketch } = useTheme();
  const themed = useMemo(() => {
    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return spec;
    return applyChartTheme(spec as ChartSpec | DashboardSpec, theme, sketch);
  }, [spec, theme, sketch]);
  /** The draft() result currently mounted on the stage (it owns the live instance). */
  const live = useRef<DraftResult | null>(null);
  const latest = useRef(themed);
  latest.current = themed;
  /** The spec the live instance last rendered, so in-place updates skip the mount pass. */
  const applied = useRef<unknown>(themed);

  // Fresh mount: on first render, "Replay entrance", and repair/quality changes.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren();
    const result = draft(latest.current, { container: el, repairLevel, quality });
    live.current = result;
    applied.current = latest.current;
    onDraftResult(result);
    let width = el.clientWidth;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (width === el.clientWidth && height === el.clientHeight) return;
      width = el.clientWidth;
      height = el.clientHeight;
      const current = live.current;
      if (current?.instance) {
        current.instance.resize();
        onDraftResult({ ...current, report: current.instance.report() });
      } else if (current?.dashboardInstance) {
        current.dashboardInstance.resize();
        onDraftResult({ ...current, report: current.dashboardInstance.report() });
      }
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      live.current?.instance?.destroy();
      live.current?.dashboardInstance?.destroy();
      live.current = null;
    };
  }, [repairLevel, quality, replayKey, onDraftResult]);

  // Data/spec changes update the live visual in place, so its marks travel to
  // the new values instead of the chart re-mounting and replaying its entrance.
  // Quality passes, chart ↔ dashboard switches, and failed updates still mount fresh.
  useEffect(() => {
    const el = ref.current;
    if (!el || applied.current === themed) return;
    applied.current = themed;
    const current = live.current;
    const checked = draft(themed, { repairLevel });
    const toDashboard = (checked.spec as { type?: unknown } | undefined)?.type === 'dashboard';
    if (!quality && checked.valid) {
      try {
        if (current?.instance && !toDashboard) {
          current.instance.update(checked.spec as ChartSpec);
          live.current = renderedDraft(checked, { instance: current.instance }, current.instance.report());
          onDraftResult(live.current);
          return;
        }
        if (current?.dashboardInstance && toDashboard) {
          current.dashboardInstance.update(checked.spec as DashboardSpec);
          live.current = renderedDraft(checked, { dashboardInstance: current.dashboardInstance }, current.dashboardInstance.report());
          onDraftResult(live.current);
          return;
        }
      } catch {
        // Fall through: a fresh mount reports the failure like any first render.
      }
    }
    current?.instance?.destroy();
    current?.dashboardInstance?.destroy();
    el.replaceChildren();
    live.current = draft(themed, { container: el, repairLevel, quality });
    onDraftResult(live.current);
  }, [themed, repairLevel, quality, onDraftResult]);

  return <div ref={ref} className={className} style={{ width: '100%', height: '100%' }} aria-label="chart" />;
}

/** A container-less draft() result completed by the live visual it was applied to. */
function renderedDraft(
  checked: DraftResult,
  mounted: Pick<DraftResult, 'instance' | 'dashboardInstance'>,
  report: NonNullable<DraftResult['report']>,
): DraftResult {
  return { ...checked, ...mounted, rendered: true, report, summary: report.summary ?? checked.summary };
}

export function VisualPlayground() {
  const [demoId, setDemoId] = useState(VISUALS[0].id);
  const [exampleId, setExampleId] = useState(VISUALS[0].id);
  const [dataCase, setDataCase] = useState<StressMutationId>('baseline');
  const { theme, setTheme } = useTheme();
  const [variant, setVariant] = useState<Variant>(0);
  /** Bumping this remounts the chart, replaying its entrance animation. */
  const [mountKey, setMountKey] = useState(0);
  /** Editor text (the source of truth for the rendered spec once edited). */
  const [source, setSource] = useState(() => fullSpecJson(initialSpec()));
  /** Last object that draft() could repair into a valid single visual. */
  const [renderInput, setRenderInput] = useState<unknown>(initialSpec);
  const [draftResult, setDraftResult] = useState<DraftResult | null>(null);
  const [repairLevel, setRepairLevel] = useState<RepairLevel>('safe');
  const [quality, setQuality] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  /** Whether the user has hand-edited away from the picked demo's spec. */
  const [edited, setEdited] = useState(false);
  /** The spec/data editor is hidden until toggled, so the visual gets full width. */
  const [showEditor, setShowEditor] = useState(false);
  /** Draggable size of the visual stage; `w: null` means fill the container width. */
  const [size, setSize] = useState<{ w: number | null; h: number }>({ w: null, h: DEFAULT_H });
  const [state, setState] = useState<EditorState>(CLEAN);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const editorBlocked = useRef(false);

  const demo = VISUALS.find((d) => d.id === demoId) ?? VISUALS[0];
  const example = REGISTRY.find((entry) => entry.id === exampleId) ?? demo;
  const dataCases = visualDataCases(demo.type);

  /** Load a freshly built demo spec into both the stage and the editor. */
  const seed = useCallback((spec: ChartSpec | DashboardSpec) => {
    editorBlocked.current = false;
    setRenderInput(spec);
    setSource(fullSpecJson(spec));
    setEdited(false);
    setState(CLEAN);
    setDraftResult(null);
  }, []);

  const pickDemo = useCallback(
    (id: string) => {
      const next = VISUALS.find((d) => d.id === id) ?? VISUALS[0];
      setDemoId(id);
      setExampleId(next.id);
      setDataCase('baseline');
      setVariant(0);
      setMountKey((k) => k + 1);
      seed(visualCaseSpec(next));
    },
    [seed],
  );

  const replayEntrance = useCallback(() => setMountKey((k) => k + 1), []);

  const changeData = useCallback(() => {
    const next: Variant = variant === 0 ? 1 : 0;
    setVariant(next);
    seed(visualCaseSpec(example, dataCase, next));
  }, [example, dataCase, variant, seed]);

  const reset = useCallback(() => seed(visualCaseSpec(example, dataCase, variant)), [example, dataCase, variant, seed]);

  const maxWidth = useCallback(() => cardRef.current?.parentElement?.clientWidth ?? Infinity, []);

  const onHandleDown = useCallback(
    (e: RPointerEvent) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = { x: e.clientX, y: e.clientY, w: cardRef.current?.offsetWidth ?? MIN_W, h: size.h };
    },
    [size.h],
  );

  const onHandleMove = useCallback(
    (e: RPointerEvent) => {
      const d = drag.current;
      if (!d) return;
      setSize({
        w: clamp(d.w + (e.clientX - d.x), MIN_W, maxWidth()),
        h: clamp(d.h + (e.clientY - d.y), MIN_H, MAX_H),
      });
    },
    [maxWidth],
  );

  const onHandleUp = useCallback((e: RPointerEvent) => {
    if (!drag.current) return;
    drag.current = null;
    e.currentTarget.releasePointerCapture(e.pointerId);
  }, []);

  const onHandleKey = useCallback(
    (e: RKeyboardEvent) => {
      if (!e.key.startsWith('Arrow')) return;
      e.preventDefault();
      const base = () => cardRef.current?.offsetWidth ?? MIN_W;
      const max = maxWidth();
      if (e.key === 'ArrowUp') setSize((s) => ({ ...s, h: clamp(s.h - STEP, MIN_H, MAX_H) }));
      else if (e.key === 'ArrowDown') setSize((s) => ({ ...s, h: clamp(s.h + STEP, MIN_H, MAX_H) }));
      else if (e.key === 'ArrowLeft') setSize((s) => ({ ...s, w: clamp((s.w ?? base()) - STEP, MIN_W, max) }));
      else if (e.key === 'ArrowRight') setSize((s) => ({ ...s, w: clamp((s.w ?? base()) + STEP, MIN_W, max) }));
    },
    [maxWidth],
  );

  const resetSize = useCallback(() => setSize({ w: null, h: DEFAULT_H }), []);

  // Pull a spec handed off from a story / spec viewer ("Open in Visual Playground").
  useEffect(() => {
    const handoff = takePlaygroundHandoff();
    if (!handoff) return;
    setSource(handoff);
    setEdited(true);
    try {
      const type = (JSON.parse(handoff) as { type?: string }).type;
      const next = VISUALS.find((entry) => entry.type === type);
      if (next) {
        setDemoId(next.id);
        setExampleId(next.id);
        setDataCase('baseline');
      }
    } catch {
      // The editor reports malformed handoffs without replacing the last valid stage.
    }
  }, []);

  // Parse + validate hand-edits (debounced); keep the last valid spec on the stage.
  useEffect(() => {
    if (!edited) return;
    const id = window.setTimeout(() => {
      const trimmed = source.trim();
      if (!trimmed) {
        editorBlocked.current = true;
        setState({ parseError: 'Enter a ChartSpec JSON object to render a visual.', errors: [], warnings: [] });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        editorBlocked.current = true;
        setState({ parseError: error instanceof Error ? error.message : 'Invalid JSON.', errors: [], warnings: [] });
        return;
      }
      const result = draft(parsed, { repairLevel });
      editorBlocked.current = !result.valid;
      setDraftResult(result);
      if (result.valid) {
        setRenderInput(parsed);
        setState({ parseError: null, errors: result.errors, warnings: result.warnings });
      } else {
        setState({ parseError: null, errors: result.errors, warnings: result.warnings });
      }
    }, 250);
    return () => window.clearTimeout(id);
  }, [source, edited, repairLevel]);

  const onDraftResult = useCallback((result: DraftResult) => {
    if (editorBlocked.current) return;
    setDraftResult(result);
    setState((current) =>
      current.parseError
        ? current
        : { parseError: null, errors: result.errors, warnings: result.warnings },
    );
  }, []);

  const status: { tone: 'ok' | 'warn' | 'err'; label: string } = state.parseError
    ? { tone: 'err', label: 'invalid JSON' }
    : state.errors.length > 0
      ? { tone: 'err', label: `${state.errors.length} error${state.errors.length === 1 ? '' : 's'}` }
      : state.warnings.length > 0
        ? { tone: 'warn', label: `${state.warnings.length} warning${state.warnings.length === 1 ? '' : 's'}` }
        : { tone: 'ok', label: 'valid spec' };

  const stageKey = useMemo(() => `${demoId}-${mountKey}`, [demoId, mountKey]);
  const draftJson = useMemo(() => toDraftJson(draftResult), [draftResult]);
  const effectiveSpec = draftResult?.spec as ChartSpec | DashboardSpec | undefined;
  const profile = useMemo(() => {
    if (!showProfile || !effectiveSpec || !Array.isArray(effectiveSpec.data)) return null;
    return profileData(effectiveSpec.data);
  }, [showProfile, effectiveSpec]);

  return (
    <div className="mx-auto w-full max-w-[1280px] px-5 py-8 sm:px-8">
      <header className="mb-9 max-w-2xl">
        <Kicker>Visual Playground</Kicker>
        <h1 className="mt-2.5 font-display text-3xl font-semibold tracking-tight text-text sm:text-[2.5rem] sm:leading-[1.1]">
          See it, then shape it
        </h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Every visual — including slicers and dashboards — is plain JSON. Pick one and watch it animate on{' '}
          <span className="font-medium text-text">mount</span> and on{' '}
          <span className="font-medium text-text">data change</span>. Drag the corner to resize it, or toggle the spec
          editor to reshape its data and config live — validation runs as you type and the stage always shows the last
          valid spec.
        </p>
      </header>

      {/* Grouped visual picker */}
      <div className="mb-6 space-y-4" role="tablist" aria-label="Choose a visual">
        {VISUAL_GROUPS.map((group) => (
          <div key={group}>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{group}</p>
            <div className="flex flex-wrap gap-2">
              {VISUALS.filter((d) => d.group === group).map((d) => {
                const active = d.id === demoId;
                return (
                  <button
                    key={d.id}
                    type="button"
                    role="tab"
                    data-visual-type={d.type}
                    aria-selected={active}
                    onClick={() => pickDemo(d.id)}
                    className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface text-muted hover:border-accent hover:text-text'
                    }`}
                  >
                    {d.title}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="mb-5 flex flex-wrap items-end gap-4 rounded-xl border border-border bg-surface-2 p-4">
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Example
          <select
            aria-label="Visual example"
            value={exampleId}
            onChange={(event) => {
              const entry = REGISTRY.find(({ id }) => id === event.target.value)!;
              setExampleId(entry.id);
              setDataCase('baseline');
              seed(visualCaseSpec(entry));
            }}
            className="max-w-64 rounded-md border border-border bg-surface p-2 text-text"
          >
            {REGISTRY.filter(({ type }) => type === demo.type).map((entry) => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Data case
          <select
            aria-label="Data case"
            value={dataCase}
            onChange={(event) => {
              const next = event.target.value as StressMutationId;
              setDataCase(next);
              seed(visualCaseSpec(example, next, variant));
            }}
            className="rounded-md border border-border bg-surface p-2 text-text"
          >
            {dataCases.map((entry) => <option key={entry.id} value={entry.id}>{entry.label} · {entry.outcome}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Chart size
          <select
            aria-label="Chart size"
            value={VISUAL_SIZES.find(({ size: s }) => s.width === size.w && s.height === size.h)?.id ?? 'custom'}
            onChange={(event) => {
              const preset = VISUAL_SIZES.find(({ id }) => id === event.target.value);
              if (preset) setSize({ w: preset.size.width, h: preset.size.height });
              else resetSize();
            }}
            className="rounded-md border border-border bg-surface p-2 text-text"
          >
            <option value="custom">Responsive / custom</option>
            {VISUAL_SIZES.map(({ id, size: s }) => <option key={id} value={id}>{id} · {s.width}×{s.height}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-xs font-semibold text-muted">
          Theme
          <select aria-label="Visual theme" value={theme} onChange={(event) => setTheme(event.target.value === 'dark' ? 'dark' : 'light')} className="rounded-md border border-border bg-surface p-2 text-text">
            <option value="light">Light</option>
            <option value="dark">Dark</option>
          </select>
        </label>
        <p className="w-full text-xs font-normal text-faint">
          {dataCases.find(({ id }) => id === dataCase)?.reason}
          {dataCase !== 'baseline' && ' Hostile cases use the shared quality-contract fixture; no hidden cleaning or aggregation is applied.'}
        </p>
      </div>

      {(state.parseError || state.errors.length > 0) && (
        <div role="alert" className="mb-5 rounded-xl border border-border bg-surface-2 p-3 text-sm text-err">
          <p className="font-semibold">Invalid input — no new visual was rendered.</p>
          <p className="mt-1">{state.parseError ?? state.errors.slice(0, 2).map((error) => `${error.path}: ${error.message}`).join(' ')}</p>
        </div>
      )}

      <div className="space-y-6">
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <Button type="button" variant="spectrum" size="sm" onClick={replayEntrance}>
                ↻ Replay entrance
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={changeData} disabled={!example.build || dataCase !== 'baseline'}>
                ⇄ Change data
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <label className="flex items-center gap-2 text-xs font-semibold text-muted">
                <input type="checkbox" checked={quality} onChange={(event) => setQuality(event.target.checked)} />
                Improve presentation (≤3 passes)
              </label>
              <Button type="button" variant="outline" size="sm" onClick={() => setShowProfile((value) => !value)} aria-pressed={showProfile}>
                Data profile
              </Button>
              {effectiveSpec && draftResult?.valid && <CopyButton value={fullSpecJson(effectiveSpec)} label="Copy effective spec" />}
              <div className="flex items-center rounded-full border border-border bg-surface-2 p-0.5">
                {(['safe', 'data'] as const).map((level) => (
                  <button
                    key={level}
                    type="button"
                    onClick={() => setRepairLevel(level)}
                    aria-pressed={repairLevel === level}
                    className={`rounded-full px-3 py-1 text-xs font-semibold transition-colors ${
                      repairLevel === level
                        ? 'bg-accent text-accent-contrast'
                        : 'text-muted hover:text-text'
                    }`}
                  >
                    {level}
                  </button>
                ))}
              </div>
              {edited && <span className="text-xs font-medium text-faint">Edited</span>}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setShowEditor((v) => !v)}
                aria-pressed={showEditor}
              >
                {showEditor ? '✕ Hide spec' : '{ } Spec & data'}
              </Button>
            </div>
          </div>
        <div
          ref={cardRef}
          data-playground-stage
          className="gx-card relative overflow-hidden"
          style={{ width: size.w ?? '100%', height: size.h, maxWidth: '100%' }}
        >
          <div className="h-full min-h-0 bg-surface">
            <DraftStage
              key={stageKey}
              spec={renderInput}
              repairLevel={repairLevel}
              quality={quality}
              replayKey={mountKey}
              className="h-full"
              onDraftResult={onDraftResult}
            />
          </div>
          <div
            role="slider"
            aria-label="Resize visual — drag, or focus and use arrow keys"
            aria-valuemin={MIN_H}
            aria-valuemax={MAX_H}
            aria-valuenow={Math.round(size.h)}
            tabIndex={0}
            onPointerDown={onHandleDown}
            onPointerMove={onHandleMove}
            onPointerUp={onHandleUp}
            onKeyDown={onHandleKey}
            onDoubleClick={resetSize}
            title="Drag to resize · double-click to reset"
            className="group absolute bottom-1 right-1 z-10 flex h-6 w-6 cursor-nwse-resize touch-none items-end justify-end rounded outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 13 13"
              aria-hidden="true"
              className="text-border-strong transition-colors group-hover:text-accent group-focus-visible:text-accent"
            >
              <path
                d="M11.5 4 L4 11.5 M11.5 7.5 L7.5 11.5 M11.5 11 L11 11.5"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
          </div>
        </div>

        {showProfile && (
          <div className="gx-card p-4" data-testid="data-profile">
            <h2 className="mb-2 font-display text-xl font-semibold text-text">Data profile</h2>
            <p className="mb-3 text-sm text-muted">Missingness, numeric/date evidence, and ambiguity describe the input — they do not change it.</p>
            <CodeBlock code={JSON.stringify(profile ?? { status: 'No inline dataset to profile.' }, null, 2)} lang="json" title="profileData()" maxHeight={360} />
          </div>
        )}
        {draftResult?.quality && (
          <div className="gx-card p-4" data-testid="quality-result">
            <h2 className="font-display text-xl font-semibold text-text">Presentation quality</h2>
            <p className="mt-2 text-sm text-muted">
              {draftResult.quality.renderPasses}/{draftResult.quality.maxPasses} render passes · stop: <span className="font-mono text-text">{draftResult.quality.stopReason}</span>
              {' · '}{draftResult.quality.applied.length} applied · {draftResult.quality.rejected.length} not applied
            </p>
            <p className="mt-2 text-xs text-faint">Explicit settings and data semantics remain yours. Unresolved diagnostics are shown below.</p>
            <p className="mt-1 text-xs text-faint">Counts describe the last draft invocation. After resizing, Replay entrance reruns the quality check at the new size.</p>
            <CodeBlock code={JSON.stringify(draftResult.quality, null, 2)} lang="json" title="Quality decisions" maxHeight={320} />
          </div>
        )}

        {/* Spec & data editor */}
        {showEditor && (
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <Chip tone={status.tone}>{status.label}</Chip>
                <span className="text-xs font-medium text-faint">Spec &amp; data (JSON)</span>
              </div>
              <Button type="button" variant="outline" size="sm" onClick={reset} disabled={!edited}>
                Reset to demo
              </Button>
            </div>
            <div className="h-[460px] bg-surface">
              <CodeMirrorEditor
                value={source}
                onChange={(next) => {
                  setSource(next);
                  setEdited(true);
                }}
                className="h-full"
                ariaLabel="Chart spec and data JSON"
              />
            </div>
            {(state.parseError || state.errors.length > 0) && (
              <div className="space-y-2 border-t border-border bg-surface-2 p-4">
                {state.parseError ? (
                  <p className="text-sm leading-relaxed text-err">{state.parseError}</p>
                ) : (
                  <ul className="space-y-1.5">
                    {state.errors.slice(0, 4).map((e, i) => (
                      <li key={`${e.path}-${i}`} className="flex flex-wrap items-baseline gap-x-2 text-sm text-muted">
                        {e.path && <span className="font-mono text-xs text-faint">{e.path}</span>}
                        <span>{e.message}</span>
                      </li>
                    ))}
                    {state.errors.length > 4 && (
                      <li className="text-xs text-faint">+{state.errors.length - 4} more…</li>
                    )}
                  </ul>
                )}
              </div>
            )}
          </Card>
        )}

        <div className="grid gap-5 lg:grid-cols-[1.05fr_0.95fr]">
          <Card className="overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-surface-2 px-4 py-3">
              <div className="flex items-center gap-2">
                <Chip tone={draftResult?.valid ? 'ok' : state.parseError ? 'err' : 'warn'}>
                  draft()
                </Chip>
                <span className="text-xs font-medium text-faint">
                  repairLevel: <span className="font-mono">{repairLevel}</span>
                </span>
              </div>
              <Chip tone={draftResult?.rendered ? 'ok' : 'neutral'}>
                {draftResult?.rendered ? 'rendered' : 'not rendered'}
              </Chip>
            </div>
            <div className="p-4">
              {draftResult?.repairs.length ? (
                <div className="mb-4 rounded-xl border border-accent/30 bg-accent-soft p-3">
                  <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-accent">
                    Applied repair rationales
                  </div>
                  <ul className="space-y-1.5">
                    {draftResult.repairs.map((repair, index) => (
                      <li key={`${repair.op.path}-${index}`} className="text-sm leading-relaxed text-muted">
                        <span className="font-mono text-xs text-faint">{repair.op.op} {repair.op.path}</span>
                        {' — '}
                        <span className="text-text">{repair.rationale}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <p className="mb-4 text-sm text-faint">
                  No repairs applied. Switch to <span className="font-mono text-text">data</span> and typo a field
                  name to see inferred fixes and rationales.
                </p>
              )}
              <CodeBlock code={draftJson} lang="json" title="DraftResult preview · use Copy effective spec for complete data" copy={false} maxHeight={520} />
            </div>
          </Card>

          <Card className="p-4">
            <div className="mb-3 flex items-center justify-between gap-3">
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-faint">
                  Render report
                </div>
                <h2 className="font-display text-xl font-semibold text-text">Diagnostics with severity</h2>
              </div>
              {draftResult?.report && <Chip tone={draftResult.report.ok ? 'ok' : 'warn'}>{draftResult.report.type}</Chip>}
            </div>
            <ReportPanel report={draftResult?.report ?? null} />
          </Card>
        </div>
      </div>
    </div>
  );
}
