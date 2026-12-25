import { chartTypeLabel, renderToSVG, type AnyRenderReport, type AnySpec, type AppliedRepair, type DataFinding } from 'graphein';
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { describeChange } from '../editor/check';
import { headline } from '../editor/words';
import { briefJson, formatJson, parseJson } from '../lib/json';
import { plural } from '../lib/plural';
import { useTheme } from '../lib/theme';
import { CopyButton } from '../ui/CopyButton';
import { withTheme } from '../lib/engine';
import { highlight } from '../ui/highlight';
import { Rich } from '../ui/Rich';
import { Tabs } from '../ui/Tabs';
import { inputFor } from './inputs';
import { runTool, tools, type Run } from './tools';

const CodeEditor = lazy(() => import('../editor/CodeEditor').then((module) => ({ default: module.CodeEditor })));

/** One tool, its input and what came back, side by side. Every tool keeps its own. */
export function Console() {
  const theme = useTheme();
  const [name, setName] = useState(tools[0].name);
  const [inputs, setInputs] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<Record<string, Run | string>>({});
  const [running, setRunning] = useState(false);
  const [view, setView] = useState('result');

  const tool = tools.find((item) => item.name === name)!;
  const text = inputs[name] ?? formatJson(inputFor(name, theme));
  const input = useMemo(() => parseJson(text), [text]);

  const run = async () => {
    if (!input.ok) return;
    setRunning(true);
    const outcome = await runTool(name, input.value).catch((error: Error) => error.message);
    setRuns((before) => ({ ...before, [name + theme]: outcome }));
    setRunning(false);
    setView('result');
  };

  // Every tool shows a result to begin with. After that it runs when asked to.
  useEffect(() => {
    if (!runs[name + theme]) void run();
  }, [name, theme]);

  return (
    <div className="console">
      <fieldset className="console-tools">
        <legend className="sr-only">Tool</legend>
        {tools.map((item) => (
          <label key={item.name} className="console-tool">
            <input type="radio" name="tool" className="sr-only" checked={item.name === name} onChange={() => setName(item.name)} />
            {item.name}
          </label>
        ))}
        <p className="border-t px-4 py-3 text-13 text-ink-2">
          <Rich>{tool.description}</Rich>
        </p>
      </fieldset>

      <section aria-label="Input" className="console-pane">
        <div className="console-bar">
          <h3 className="font-semibold">Input</h3>
          <div className="flex items-center gap-1">
            <button type="button" className="button" data-quiet disabled={!(name in inputs)} onClick={() => setInputs(({ [name]: _changed, ...others }) => others)}>
              Reset
            </button>
            <button type="button" className="button" data-primary disabled={!input.ok || running} onClick={() => void run()}>
              Run {name}
            </button>
          </div>
        </div>
        <Suspense fallback={<p className="p-4 text-ink-2">Loading the editor…</p>}>
          <CodeEditor
            key={name + theme}
            label={`Input for ${name}, as JSON`}
            text={text}
            document={undefined}
            problems={input.ok ? [] : [{ severity: 'error', path: '', fixes: [], ...input.problem }]}
            onChange={(next) => setInputs((before) => ({ ...before, [name]: next }))}
            onFix={() => undefined}
            onFormat={() => input.ok && setInputs((before) => ({ ...before, [name]: formatJson(input.value) }))}
            onHelp={() => undefined}
          />
        </Suspense>
        {!input.ok && <p className="border-t px-4 py-2 text-13">{input.problem.message}</p>}
      </section>

      <section aria-label="Output" className="console-pane">
        <Tabs
          label="Output"
          value={view}
          onChange={setView}
          tabs={[
            { id: 'result', label: 'Result', panel: <Result run={runs[name + theme]} /> },
            { id: 'call', label: 'Call', panel: <Call name={name} input={input.ok ? input.value : null} /> },
          ]}
        />
      </section>
    </div>
  );
}

interface Payload {
  ok?: boolean;
  valid?: boolean;
  message?: string;
  report?: AnyRenderReport;
  summary?: string;
  errors?: { path: string; message: string }[];
  warnings?: unknown[];
  repairDetails?: AppliedRepair[];
  appliedDetails?: AppliedRepair[];
  /** A corrected or a composed spec. */
  spec?: AnySpec;
  /** What an agent should make sure of before it relies on the result. */
  findings?: DataFinding[];
  recommendations?: { spec: AnySpec; rationale: string }[];
  chartTypes?: unknown[];
  inputRows?: number;
  rowCount?: number;
  type?: string;
  schema?: unknown;
}

/** The gist of a result, for people. Agents get the JSON below it. */
function gist({ report, valid, errors, warnings, message, spec, recommendations, chartTypes, inputRows, rowCount, type, schema, summary }: Payload): string {
  if (message) return message;
  if (report) return `${headline(report)}.`;
  if (errors?.length) return `${plural(errors.length, 'error')} to fix.`;
  if (recommendations) return `${plural(recommendations.length, 'suggestion')}, the best one first: ${recommendations.map(({ spec }) => spec.type).join(', ')}.`;
  if (spec?.type === 'dashboard') return `A page of ${plural(spec.views.length, 'view')} that filter each other.`;
  if (chartTypes) return `${plural(chartTypes.length, 'type')}, each with what it needs and an example.`;
  if (rowCount !== undefined) return `${plural(inputRows ?? 0, 'row')} in, ${plural(rowCount, 'row')} out.`;
  if (schema) return `Everything a ${type} chart takes, as JSON Schema.`;
  if (valid) return warnings?.length ? `Valid, with ${plural(warnings.length, 'warning')}.` : 'Valid.';
  return summary ?? 'Done.';
}

/** What the specs in an answer draw, for the tools that don't draw it themselves. */
function Pictures({ specs }: { specs: AnySpec[] }) {
  const theme = useTheme();
  const pictures = useMemo(
    () =>
      specs.map((spec, i) => {
        const size = spec.type === 'dashboard' ? { width: 1000 } : specs.length > 1 ? { width: 360, height: 220 } : { width: 560, height: 320 };
        return { type: spec.type, svg: renderToSVG(spec.theme ? spec : withTheme(spec, theme), { ...size, idPrefix: `answer-${i}` }).svg };
      }),
    [specs, theme],
  );
  return (
    <div className={`grid gap-x-6 gap-y-4 border-b p-4 ${pictures.length > 1 ? 'grid-cols-[repeat(auto-fit,minmax(200px,1fr))]' : ''}`}>
      {pictures.map(({ type, svg }, i) => (
        <figure key={i}>
          {pictures.length > 1 && type !== 'dashboard' && <figcaption className="mb-1 text-13 font-semibold">{chartTypeLabel(type)}</figcaption>}
          <div className="[&>svg]:block [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{ __html: svg }} />
        </figure>
      ))}
    </div>
  );
}

/** The specs to show. One whose rows were left out of the answer gets them from the question. */
function specsIn({ spec, recommendations, valid }: Payload, input: unknown): AnySpec[] {
  const rows = (input as { data?: unknown } | null)?.data;
  return (recommendations?.map((item) => item.spec) ?? (spec && valid !== false ? [spec] : []))
    .map((each) => ('data' in each || !Array.isArray(rows) ? each : ({ ...each, data: rows } as AnySpec)))
    .filter((each) => Array.isArray((each as { data?: unknown }).data));
}

/** A result can be longer than anyone will read here. Copying it still gets all of it. */
const MOST = 12_000;

function Result({ run }: { run: Run | string | undefined }) {
  if (!run) return <p className="p-4 text-ink-2">Running…</p>;
  if (typeof run === 'string') return <p className="p-4">The tool did not answer: {run}</p>;
  return <Answer run={run} />;
}

function Answer({ run: { input, result, onServer, took } }: { run: Run }) {
  const image = result.content.find((block) => block.type === 'image');
  const text = result.content.map((block) => (block.type === 'text' ? block.text : '')).join('\n');
  const { payload, json, specs } = useMemo(() => {
    const parsed = parseJson(text);
    const answer = (parsed.ok ? parsed.value : { message: text }) as Payload;
    return { payload: answer, json: parsed.ok ? briefJson(parsed.value) : text, specs: image ? [] : specsIn(answer, input) };
  }, [text, input, image]);
  const repairs = payload.repairDetails ?? payload.appliedDetails ?? [];
  const decisions = payload.findings?.filter(({ requiresDecision }) => requiresDecision) ?? [];

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {image && <img src={`data:${image.mimeType};base64,${image.data}`} alt={payload.summary ?? 'The drawn chart'} className="block w-full border-b p-4" />}
      {specs.length > 0 && <Pictures specs={specs} />}
      <div className="grid gap-2 border-b px-4 py-3">
        <p role="status">{gist(payload)}</p>
        {repairs.length > 0 && (
          <ul aria-label="Repairs" className="text-13">
            {repairs.map(({ op, rationale }, index) => (
              <li key={index}>
                Repaired <span className="font-mono text-12">{op.path || 'spec'}</span>: {describeChange(op).toLowerCase()}
                {!/^validator/.test(rationale) && <span className="text-ink-2"> ({rationale})</span>}
              </li>
            ))}
          </ul>
        )}
        {decisions.map(({ message }, index) => (
          <p key={index} className="text-13">
            {message}
          </p>
        ))}
        <p className="text-13 text-ink-2">
          {onServer ? `Run by the graphein-mcp package on this server, in ${took} ms.` : `This copy of the site has no server, so the tool ran in your browser, in ${took} ms. It is the same code, drawing on the browser’s canvas.`}
        </p>
      </div>
      <div className="relative">
        <pre className="syntax whitespace-pre-wrap break-words px-4 py-3" dangerouslySetInnerHTML={{ __html: highlight(json.slice(0, MOST), 'json') }} />
        {json.length > MOST && <p className="px-4 pb-4 text-13 text-ink-2">And {(json.length - MOST).toLocaleString('en')} more characters.</p>}
        <div className="absolute right-2 top-1.5">
          <CopyButton text={text} icon className="bg-paper">
            Copy result
          </CopyButton>
        </div>
      </div>
    </div>
  );
}

/** The message an MCP client sends, as it goes over the wire. */
function Call({ name, input }: { name: string; input: unknown }) {
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } };
  return (
    <div className="relative min-h-0 flex-1 overflow-y-auto">
      <pre className="syntax whitespace-pre-wrap break-words px-4 py-3" dangerouslySetInnerHTML={{ __html: highlight(briefJson(call), 'json') }} />
      <div className="absolute right-2 top-1.5">
        <CopyButton text={() => formatJson(call)} icon className="bg-paper">
          Copy call
        </CopyButton>
      </div>
    </div>
  );
}
