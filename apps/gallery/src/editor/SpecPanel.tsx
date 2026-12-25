import { lazy, Suspense, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { briefJson } from '../lib/json';
import { plural } from '../lib/plural';
import { highlight } from '../ui/highlight';
import { Icon } from '../ui/Icon';
import type { Help } from './assist';
import { repair, type Fix, type Problem, type RepairLevel } from './check';
import type { CodeEditorHandle } from './CodeEditor';
import type { Workspace } from './useWorkspace';

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })));

/** What stands in for the editor while it loads: the same text in the same place. */
function StillText({ spec }: { spec: unknown }) {
  const html = useMemo(() => highlight(briefJson(spec), 'json'), [spec]);
  return <pre className="syntax min-h-0 flex-1 overflow-hidden whitespace-pre-wrap py-3 pl-[30px]" dangerouslySetInnerHTML={{ __html: html }} />;
}

interface SpecPanelProps {
  workspace: Workspace;
  onPasteOver(text: string): boolean;
  repairLevel: RepairLevel;
}

export function SpecPanel({ workspace, onPasteOver, repairLevel }: SpecPanelProps) {
  const { text, checked, parsed, actions } = workspace;
  const editor = useRef<CodeEditorHandle>(null);
  const [help, setHelp] = useState<Help | null>(null);

  return (
    <>
      <Suspense fallback={<StillText spec={parsed} />}>
        <CodeEditor
          handle={editor}
          text={text}
          document={parsed}
          problems={checked.problems}
          onChange={actions.type}
          onPasteOver={onPasteOver}
          onFix={(fix) => actions.fix(fix.patch)}
          onFormat={actions.format}
          onHelp={setHelp}
        />
      </Suspense>
      <Problems workspace={workspace} level={repairLevel} onGo={({ from, to }) => editor.current?.goTo(from, to)} />
      <HelpLine help={help} />
    </>
  );
}

interface ProblemsProps {
  workspace: Workspace;
  level: RepairLevel;
  onGo(problem: Problem): void;
}

function Problems({ workspace, level, onGo }: ProblemsProps) {
  const { checked, spelling, actions } = workspace;
  const { value } = checked;
  const problems = checked.problems.filter(({ severity }) => severity !== 'info');
  const notes = checked.problems.filter(({ severity }) => severity === 'info');
  const mended = useMemo(() => (problems.length > 0 && value !== undefined ? repair(value, level, spelling) : null), [checked, level, spelling]);
  const changes = mended?.changes ?? [];
  const rows = (items: Problem[]) => (
    <ul className="pb-2">
      {items.map((problem, index) => (
        <ProblemRow key={index} problem={problem} onGo={() => onGo(problem)} onFix={(fix) => actions.fix(fix.patch)} />
      ))}
    </ul>
  );
  const notesBelow = notes.length > 0 && (
    <details className="shrink-0 border-t text-13">
      <summary className="px-4 py-2">{plural(notes.length, 'note')} on this spec</summary>
      {rows(notes)}
    </details>
  );
  if (problems.length === 0) return notesBelow;

  return (
    <section aria-label="Problems in the spec" className="max-h-[45%] shrink-0 overflow-y-auto border-t">
      <div className="flex min-h-10 items-center justify-between gap-3 py-1 pl-4 pr-2">
        <h2 className="text-13 font-semibold">{plural(problems.length, 'problem')}</h2>
        {changes.length > 0 && (
          <button type="button" className="button" data-primary onClick={() => actions.replaceSpec(mended!.spec)}>
            {changes.length > 1 ? `Fix all ${changes.length}` : 'Fix it'}
          </button>
        )}
      </div>
      {rows(problems)}
      {changes.length > 1 && (
        <details className="border-t px-4 py-2 text-12">
          <summary>What “Fix all” changes</summary>
          <ul className="mt-1.5 grid gap-1">
            {changes.map(({ path, change, reason }, index) => (
              <li key={index}>
                <span className="font-mono">{path || 'spec'}</span>: {change.toLowerCase()}
                {reason && <span className="text-ink-2"> ({reason})</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
      {notesBelow}
    </section>
  );
}

function ProblemRow({ problem, onGo, onFix }: { problem: Problem; onGo(): void; onFix(fix: Fix): void }) {
  const isError = problem.severity === 'error';
  return (
    <li className="flex items-start gap-2 py-1 pl-4 pr-2 text-13">
      <Icon name={isError ? 'error' : problem.severity === 'info' ? 'info' : 'warning'} size={14} className={`mt-0.5 shrink-0 ${isError ? 'text-bad' : 'text-ink-2'}`} />
      <button type="button" className="min-w-0 flex-1 text-left" onClick={onGo} title="Show it in the spec">
        <span className="sr-only">{{ error: 'Error: ', warning: 'Warning: ', info: '' }[problem.severity]}</span>
        {problem.path && <span className="font-mono text-12">{problem.path} </span>}
        <span className={problem.path ? 'text-ink-2' : ''}>{problem.message}</span>
      </button>
      {problem.fixes.map((fix) => (
        <button key={fix.label} type="button" className="link shrink-0 whitespace-nowrap" onClick={() => onFix(fix)}>
          {fix.label}
        </button>
      ))}
    </li>
  );
}

/** Explains the property the cursor is in, so no one needs a mouse to read the documentation. */
function HelpLine({ help }: { help: Help | null }) {
  return (
    <p className="line-clamp-2 h-[53px] shrink-0 border-t px-4 py-2 text-12 text-ink-2">
      {help ? (
        <>
          <Link to={help.link} className="link font-mono text-ink">
            {help.name}
          </Link>{' '}
          {help.description || (help.type === 'object' ? 'Has options of its own. Ctrl and Space list them.' : `Takes ${help.type}.`)}
        </>
      ) : (
        'Place the cursor on a property to read what it does. Ctrl and Space list what can go there.'
      )}
    </p>
  );
}
