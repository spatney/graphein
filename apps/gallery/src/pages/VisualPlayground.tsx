import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as RKeyboardEvent,
  type PointerEvent as RPointerEvent,
} from 'react';
import { draft, type ChartSpec, type DraftResult, type ValidationError } from 'graphein';
import { ReportPanel } from '../components/chart/ReportPanel';
import { CodeMirrorEditor } from '../components/editor/CodeMirrorEditor';
import { CodeBlock } from '../components/ui/CodeBlock';
import { Button, Card, Chip, Kicker } from '../components/ui/primitives';
import { applyChartTheme, fullSpecJson } from '../lib/chart';
import { takePlaygroundHandoff } from '../lib/playground';
import { useTheme } from '../state/theme';
import { DEMOS, GROUP_ORDER, type Variant } from './animDemos';

interface EditorState {
  parseError: string | null;
  errors: ValidationError[];
  warnings: ValidationError[];
}

const CLEAN: EditorState = { parseError: null, errors: [], warnings: [] };
type RepairLevel = 'safe' | 'data';

const MIN_W = 320;
const MIN_H = 240;
const MAX_H = 1100;
const DEFAULT_H = 440;
const STEP = 24;

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function toDraftJson(result: DraftResult | null): string {
  if (!result) return '{\n  "status": "waiting for first draft() pass"\n}';
  const { instance: _instance, ...rest } = result;
  return JSON.stringify({ ...rest, instance: result.instance ? 'ChartInstance' : undefined }, null, 2);
}

function DraftStage({
  spec,
  repairLevel,
  replayKey,
  className,
  onDraftResult,
}: {
  spec: unknown;
  repairLevel: RepairLevel;
  replayKey: number;
  className?: string;
  onDraftResult(result: DraftResult): void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const { theme, sketch } = useTheme();
  const themed = useMemo(() => {
    if (typeof spec !== 'object' || spec === null || Array.isArray(spec)) return spec;
    return applyChartTheme(spec as ChartSpec, theme, sketch);
  }, [spec, theme, sketch]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.replaceChildren();
    const result = draft(themed, { container: el, repairLevel });
    onDraftResult(result);
    return () => {
      result.instance?.destroy();
    };
  }, [themed, repairLevel, replayKey, onDraftResult]);

  return <div ref={ref} className={className} style={{ width: '100%', height: '100%' }} aria-label="chart" />;
}

export function VisualPlayground() {
  const [demoId, setDemoId] = useState(DEMOS[0].id);
  const [variant, setVariant] = useState<Variant>(0);
  /** Bumping this remounts the chart, replaying its entrance animation. */
  const [mountKey, setMountKey] = useState(0);
  /** Editor text (the source of truth for the rendered spec once edited). */
  const [source, setSource] = useState(() => fullSpecJson(DEMOS[0].build(0)));
  /** Last object that draft() could repair into a valid single visual. */
  const [renderInput, setRenderInput] = useState<unknown>(() => DEMOS[0].build(0));
  const [draftResult, setDraftResult] = useState<DraftResult | null>(null);
  const [repairLevel, setRepairLevel] = useState<RepairLevel>('safe');
  /** Whether the user has hand-edited away from the picked demo's spec. */
  const [edited, setEdited] = useState(false);
  /** The spec/data editor is hidden until toggled, so the visual gets full width. */
  const [showEditor, setShowEditor] = useState(false);
  /** Draggable size of the visual stage; `w: null` means fill the container width. */
  const [size, setSize] = useState<{ w: number | null; h: number }>({ w: null, h: DEFAULT_H });
  const [state, setState] = useState<EditorState>(CLEAN);

  const cardRef = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; w: number; h: number } | null>(null);

  const demo = DEMOS.find((d) => d.id === demoId) ?? DEMOS[0];

  /** Load a freshly built demo spec into both the stage and the editor. */
  const seed = useCallback((spec: ChartSpec) => {
    setRenderInput(spec);
    setSource(fullSpecJson(spec));
    setEdited(false);
    setState(CLEAN);
    setDraftResult(null);
  }, []);

  const pickDemo = useCallback(
    (id: string) => {
      const next = DEMOS.find((d) => d.id === id) ?? DEMOS[0];
      setDemoId(id);
      setVariant(0);
      setMountKey((k) => k + 1);
      seed(next.build(0));
    },
    [seed],
  );

  const replayEntrance = useCallback(() => setMountKey((k) => k + 1), []);

  const changeData = useCallback(() => {
    const next: Variant = variant === 0 ? 1 : 0;
    setVariant(next);
    seed(demo.build(next));
  }, [demo, variant, seed]);

  const reset = useCallback(() => seed(demo.build(variant)), [demo, variant, seed]);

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
  }, []);

  // Parse + validate hand-edits (debounced); keep the last valid spec on the stage.
  useEffect(() => {
    if (!edited) return;
    const id = window.setTimeout(() => {
      const trimmed = source.trim();
      if (!trimmed) {
        setState({ parseError: 'Enter a ChartSpec JSON object to render a visual.', errors: [], warnings: [] });
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch (error) {
        setState({ parseError: error instanceof Error ? error.message : 'Invalid JSON.', errors: [], warnings: [] });
        return;
      }
      if ((parsed as { type?: string })?.type === 'dashboard') {
        setState({
          parseError: 'Dashboards are multi-view pages — this playground renders single visuals.',
          errors: [],
          warnings: [],
        });
        return;
      }
      const result = draft(parsed, { repairLevel });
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

  return (
    <div className="mx-auto w-full max-w-[1280px] px-5 py-8 sm:px-8">
      <header className="mb-9 max-w-2xl">
        <Kicker>Visual Playground</Kicker>
        <h1 className="mt-2.5 font-display text-3xl font-semibold tracking-tight text-text sm:text-[2.5rem] sm:leading-[1.1]">
          See it, then shape it
        </h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Every visual is plain JSON. Pick one and watch it animate on{' '}
          <span className="font-medium text-text">mount</span> and on{' '}
          <span className="font-medium text-text">data change</span>. Drag the corner to resize it, or toggle the spec
          editor to reshape its data and config live — validation runs as you type and the stage always shows the last
          valid spec.
        </p>
      </header>

      {/* Grouped visual picker */}
      <div className="mb-6 space-y-4" role="tablist" aria-label="Choose a visual">
        {GROUP_ORDER.map((group) => (
          <div key={group}>
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">{group}</p>
            <div className="flex flex-wrap gap-2">
              {DEMOS.filter((d) => d.group === group).map((d) => {
                const active = d.id === demoId;
                return (
                  <button
                    key={d.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => pickDemo(d.id)}
                    className={`rounded-full border px-3.5 py-1.5 text-sm font-semibold transition-colors ${
                      active
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface text-muted hover:border-accent hover:text-text'
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="space-y-6">
        {/* Stage — drag the corner grip to resize width + height */}
        <div
          ref={cardRef}
          className="gx-card relative flex flex-col overflow-hidden"
          style={{ width: size.w ?? '100%', height: size.h, maxWidth: '100%' }}
        >
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <Button type="button" variant="spectrum" size="sm" onClick={replayEntrance}>
                ↻ Replay entrance
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={changeData}>
                ⇄ Change data
              </Button>
            </div>
            <div className="flex flex-wrap items-center gap-3">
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
          <div className="min-h-0 flex-1 bg-surface p-4">
            <DraftStage
              key={stageKey}
              spec={renderInput}
              repairLevel={repairLevel}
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
              <CodeBlock code={draftJson} lang="json" title="DraftResult" maxHeight={520} />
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
