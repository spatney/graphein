import { useCallback, useMemo, useState } from 'react';
import { ChartCanvas } from '../components/chart/ChartCanvas';
import { Button, Callout, Card, Kicker } from '../components/ui/primitives';
import { DEMOS, GROUP_BLURB, GROUP_ORDER, type Variant } from './animDemos';

export function AnimationPlayground() {
  const [demoId, setDemoId] = useState(DEMOS[0].id);
  const [variant, setVariant] = useState<Variant>(0);
  /** Bumping this remounts the chart, replaying its entrance animation. */
  const [mountKey, setMountKey] = useState(0);

  const demo = DEMOS.find((d) => d.id === demoId) ?? DEMOS[0];

  const pickDemo = useCallback((id: string) => {
    setDemoId(id);
    setVariant(0);
    setMountKey((k) => k + 1);
  }, []);

  const replayEntrance = useCallback(() => setMountKey((k) => k + 1), []);
  const changeData = useCallback(() => setVariant((v) => (v === 0 ? 1 : 0)), []);

  const spec = useMemo(() => demo.build(variant), [demo, variant]);

  return (
    <div className="mx-auto w-full max-w-[1200px] px-5 py-8 sm:px-8">
      <header className="mb-9 max-w-2xl">
        <Kicker>Animation Playground</Kicker>
        <h1 className="mt-2.5 font-display text-3xl font-semibold tracking-tight text-text sm:text-[2.5rem] sm:leading-[1.1]">
          See the motion
        </h1>
        <p className="mt-3 text-base leading-relaxed text-muted">
          Graphein animates on <span className="font-medium text-text">mount</span> (a mark-aware entrance) and on{' '}
          <span className="font-medium text-text">update</span> (a smooth transition). Visuals are grouped by how they
          move — pick one, then replay its load animation or swap the dataset to watch it react. Every spec is plain JSON
          with its real bells and whistles (series, legends, annotations, insights, trendlines, conditional formats).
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

      <section className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* Stage */}
        <Card className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
            <div className="flex items-center gap-2">
              <Button type="button" variant="spectrum" size="sm" onClick={replayEntrance}>
                ↻ Replay entrance
              </Button>
              <Button type="button" variant="outline" size="sm" onClick={changeData}>
                ⇄ Change data
              </Button>
            </div>
            <span className="text-xs font-medium text-faint">Dataset {variant === 0 ? 'A' : 'B'}</span>
          </div>
          <div className="h-[440px] bg-surface p-4">
            <ChartCanvas key={`${demoId}-${mountKey}`} spec={spec} className="h-full" />
          </div>
        </Card>

        {/* Notes */}
        <div className="space-y-6">
          <Card className="space-y-3 p-5">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-faint">{demo.group}</p>
              <h2 className="mt-1 font-display text-base font-semibold text-text">What to watch</h2>
            </div>
            <p className="text-sm leading-relaxed text-muted">{demo.watch}</p>
            <p className="border-t border-border pt-3 text-sm leading-relaxed text-muted">{GROUP_BLURB[demo.group]}</p>
            <ul className="space-y-2 border-t border-border pt-3 text-sm leading-relaxed text-muted">
              <li className="flex gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span>
                  <span className="font-medium text-text">Replay entrance</span> remounts the chart, so the load
                  animation plays from the start.
                </span>
              </li>
              <li className="flex gap-2.5">
                <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" aria-hidden="true" />
                <span>
                  <span className="font-medium text-text">Change data</span> swaps the dataset in place, driving the
                  update transition.
                </span>
              </li>
            </ul>
          </Card>

          <Callout tone="neutral" title="Reduced motion">
            Animations are automatically disabled when the OS requests reduced motion, and by the screenshot
            kill-switch (<span className="font-mono text-xs">__GRAPHEIN_DISABLE_ANIM</span>) — the final frame is always
            pixel-identical to a static draw.
          </Callout>
        </div>
      </section>
    </div>
  );
}
