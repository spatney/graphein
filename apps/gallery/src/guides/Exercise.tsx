import { Chart, Dashboard } from '@graphein/react';
import { applyPatch, type AnySpec } from 'graphein';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { check } from '../editor/check';
import { withTheme } from '../lib/engine';
import { formatJson } from '../lib/json';
import { useTheme } from '../lib/theme';
import { Icon } from '../ui/Icon';
import { Rich } from '../ui/Rich';
import { exercises } from './exercises';
import { complete } from './progress';
import { chapters } from './registry';

const CodeEditor = lazy(() => import('../editor/CodeEditor').then((module) => ({ default: module.CodeEditor })));

/** The part of a chapter where the reader changes a spec. It notices by itself when they are done. */
export function Exercise({ chapter }: { chapter: string }) {
  const { task, starter, answer, check: missing } = exercises[chapter];
  const theme = useTheme();
  const [text, setText] = useState(() => formatJson(starter));
  const [shown, setShown] = useState<AnySpec | null>(null);

  const checked = useMemo(() => check(text, null), [text]);
  const { spec, problems, value } = checked;
  const hint = spec ? missing(spec) : null;
  const done = spec !== null && hint === null;
  const started = text !== formatJson(starter);
  const drawn = spec ?? shown;

  useEffect(() => {
    if (spec) setShown(spec);
  }, [spec]);
  useEffect(() => {
    if (done) complete(chapter);
  }, [done, chapter]);

  const next = chapters[chapters.findIndex(({ id }) => id === chapter) + 1];
  const [error] = problems;

  return (
    <section aria-label="Your turn" className="mt-10 border-t pt-6">
      <h2 className="text-20 font-semibold tracking-[-0.01em]">Your turn</h2>
      <p className="mt-2 max-w-[68ch] text-16">
        <Rich>{task}</Rich>
      </p>
      <div className="exercise">
        <div className="flex min-w-0 flex-col">
          <Suspense fallback={<p className="p-4 text-ink-2">Loading the editor…</p>}>
            <CodeEditor
              text={text}
              document={value}
              problems={problems}
              onChange={setText}
              onFix={(fix) => setText(formatJson(applyPatch(value, fix.patch)))}
              onFormat={() => value !== undefined && setText(formatJson(value))}
              onHelp={() => undefined}
            />
          </Suspense>
        </div>
        <div className="min-h-80 min-w-0 p-4">
          {drawn === null ? (
            <div className="grid h-full place-content-center">
              <p className="max-w-[36ch]">
                {error?.path && <span className="font-mono text-13">{error.path} </span>}
                {error?.message}
              </p>
            </div>
          ) : drawn.type === 'dashboard' ? (
            <Dashboard spec={withTheme(drawn, theme)} />
          ) : (
            <Chart spec={withTheme(drawn, theme)} />
          )}
        </div>
      </div>
      <div className="flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 border-b py-2">
        <p role="status" className="flex min-w-0 flex-1 basis-64 items-center gap-2">
          {done && <Icon name="check" className="shrink-0 text-good" />}
          <span>{done ? 'Done. That is what the chart needed.' : !started ? 'Change the spec, and the chart follows.' : spec ? <Rich>{hint!}</Rich> : drawn && `${error?.message} The chart shows the last version that worked.`}</span>
        </p>
        {!done && (
          <button type="button" className="button" onClick={() => setText(formatJson(answer))}>
            Show the answer
          </button>
        )}
        {started && (
          <button type="button" className="button" onClick={() => setText(formatJson(starter))}>
            Start over
          </button>
        )}
        {next && (
          <Link to={`/guides/tutorial/${next.id}`} className="button" data-primary={done || undefined}>
            Next: {next.title}
          </Link>
        )}
      </div>
    </section>
  );
}
