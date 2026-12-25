import { Chart } from '@graphein/react';
import { chartTypeLabel, recommendChart, recommendDashboard, type AnySpec, type Datum, type RecommendedChart, type TableSpec } from 'graphein';
import { useMemo, useState } from 'react';
import { withTheme } from '../lib/engine';
import { plural } from '../lib/plural';
import { useTheme } from '../lib/theme';
import { columnsUsed } from './awkward';
import { readRows } from './rows';
import type { Workspace } from './useWorkspace';

interface Dataset {
  id: string;
  label: string;
  rows: Datum[];
}

/** A dashboard can have a dataset of its own and more in its views. */
function datasetsOf(spec: AnySpec | null): Dataset[] {
  if (!spec) return [];
  const own = Array.isArray((spec as { data?: unknown }).data) ? [{ id: '', label: 'Shared by the views', rows: (spec as { data: Datum[] }).data }] : [];
  if (spec.type !== 'dashboard') return own;
  return [...own, ...spec.views.filter((view) => Array.isArray((view.spec as { data?: unknown }).data)).map((view) => ({ id: view.id, label: view.title ?? view.id, rows: (view.spec as { data: Datum[] }).data }))];
}

const columnsOf = (rows: Datum[]) => [...new Set(rows.slice(0, 50).flatMap((row) => Object.keys(row ?? {})))];

interface DataPanelProps {
  workspace: Workspace;
  /** A table that was pasted elsewhere on the page, to decide about here. */
  pasted: string;
  /** Called once `pasted` has been dealt with. */
  onDone(): void;
}

export function DataPanel({ workspace, pasted, onDone }: DataPanelProps) {
  const theme = useTheme();
  const [chosen, setChosen] = useState('');
  const [pasting, setPasting] = useState(pasted !== '');
  const close = () => {
    setPasting(false);
    onDone();
  };
  const sets = useMemo(() => datasetsOf(workspace.parsed as AnySpec | null), [workspace.parsed]);
  const set = sets.find(({ id }) => id === chosen) ?? sets[0];

  const table = useMemo((): TableSpec | null => {
    if (!set?.rows.length) return null;
    return { type: 'table', theme, data: set.rows, columns: columnsOf(set.rows).map((field) => ({ field })) } as TableSpec;
  }, [set, theme]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 items-center justify-between gap-3 py-1 pl-4 pr-2 text-13">
        {sets.length > 1 ? (
          <select aria-label="Which data" className="field" value={set.id} onChange={(event) => setChosen(event.target.value)}>
            {sets.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        ) : (
          <p>{set ? `${plural(set.rows.length, 'row')}, ${plural(columnsOf(set.rows).length, 'column')}` : 'This spec has no rows of its own.'}</p>
        )}
        <button type="button" className="button" aria-expanded={pasting} onClick={() => (pasting ? close() : setPasting(true))}>
          {pasting ? 'Close' : 'Use other data'}
        </button>
      </div>
      {pasting ? <PasteRows workspace={workspace} start={pasted} onDone={close} /> : table && <Chart spec={table} className="min-h-0 flex-1 px-4 pb-4" />}
    </div>
  );
}

/** The specs that suit some rows: a whole page, then charts, the best first. */
function specsFor(rows: Datum[]): { name: string; spec: AnySpec; why: string }[] {
  const page = recommendDashboard(rows)?.spec;
  const charts = (recommendChart(rows) as RecommendedChart[]).slice(0, 4).map(({ spec, rationale }) => ({ name: chartTypeLabel(spec.type), spec, why: rationale }));
  return [...(page ? [{ name: 'Dashboard', spec: page, why: 'Filters, figures and charts on one page. Each filters the others.' }] : []), ...charts];
}

function PasteRows({ workspace, start, onDone }: { workspace: Workspace; start: string; onDone(): void }) {
  const [text, setText] = useState(start);
  const { rows, notes, error } = useMemo(() => {
    if (!text.trim()) return { rows: [] as Datum[], notes: [], error: '' };
    try {
      return { ...readRows(text), error: '' };
    } catch (problem) {
      return { rows: [] as Datum[], notes: [], error: (problem as Error).message };
    }
  }, [text]);

  const spec = workspace.parsed as AnySpec | null;
  const columns = columnsOf(rows);
  const missing = spec && rows.length ? columnsUsed(spec).filter((column) => !columns.includes(column)) : [];
  const better = useMemo(() => (missing.length > 0 ? specsFor(rows) : []), [rows, missing.length]);

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-4 pb-4">
      <label className="flex min-h-40 flex-1 flex-col gap-1.5 text-13">
        Paste rows from a spreadsheet, or CSV or JSON. The first line names the columns.
        <textarea
          className="field min-h-0 flex-1 resize-none font-mono text-12"
          spellCheck={false}
          autoFocus
          value={text}
          placeholder={'month,sales\nJan,120\nFeb,150'}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <div role="status" className="text-13">
        {error && <p className="text-bad">{error}</p>}
        {rows.length > 0 && (
          <p>
            {plural(rows.length, 'row')} with {columns.join(', ')}.
            {missing.length > 0 && ` The chart looks for ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not among them. Start from one that fits:`}
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="mt-1 text-ink-2">
            {note}
          </p>
        ))}
      </div>
      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {better.map(({ name, spec: choice, why }, index) => (
            <button
              key={name}
              type="button"
              className="button"
              data-primary={index === 0 || undefined}
              title={why}
              onClick={() => {
                workspace.actions.replaceSpec(withTheme(choice, workspace.theme));
                onDone();
              }}
            >
              {name}
            </button>
          ))}
          <button
            type="button"
            className="button"
            data-primary={missing.length === 0 || undefined}
            onClick={() => {
              workspace.actions.setRows(rows);
              onDone();
            }}
          >
            {missing.length > 0 ? 'Keep this chart' : 'Use these rows'}
          </button>
        </div>
      )}
    </div>
  );
}
