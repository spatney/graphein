import { DIAGNOSTIC_CATALOG, draft, profileData, summarize, type AnyRenderReport, type AnySpec, type Datum, type DetailedColumnProfile, type DraftResult, type QualityStopReason, type RenderDiagnostic } from 'graphein';
import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { plural } from '../lib/plural';
import { CopyButton } from '../ui/CopyButton';
import { Icon } from '../ui/Icon';
import { describeChange, type RepairLevel } from './check';
import { Choice } from './Controls';
import type { Workspace } from './useWorkspace';
import { markName, toCheck } from './words';

interface ReportPanelProps {
  workspace: Workspace;
  report: AnyRenderReport | null;
  failure?: string;
  /** The size the chart has on the stage. */
  measure(): { width: number; height: number };
  repairLevel: RepairLevel;
  onRepairLevel(level: RepairLevel): void;
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t px-4 py-4 first:border-t-0">
      <h2 className="mb-2 text-13 font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export function ReportPanel({ workspace, report, failure, measure, repairLevel, onRepairLevel }: ReportPanelProps) {
  const spec = workspace.drawn;
  if (failure) return <p className="p-4 text-13">Drawing this spec failed: {failure}</p>;
  if (!spec || !report) return <p className="p-4 text-13 text-ink-2">The report appears once the spec can be drawn.</p>;
  const issues = toCheck(report);
  const notes = report.diagnostics.filter(({ severity }) => severity === 'info');
  const summary = report.summary ?? (spec.type === 'dashboard' ? '' : summarize(spec));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto text-13">
      <Part title={issues.length > 0 ? `${plural(issues.length, 'thing')} to check` : 'Nothing to fix'}>
        {issues.length === 0 && <p>{notes.length > 0 ? 'The chart reads well as it is.' : 'No label is cut off, nothing overlaps, and every color can be told from its background.'}</p>}
        <Findings findings={issues} workspace={workspace} />
      </Part>
      {notes.length > 0 && (
        <Part title="Good to know">
          <Findings findings={notes} workspace={workspace} />
        </Part>
      )}
      {summary && (
        <Part title="Description for screen readers">
          <p>{summary}</p>
          <div className="mt-2">
            <CopyButton text={summary}>Copy description</CopyButton>
          </div>
        </Part>
      )}
      <Part title="What was drawn">
        <Drawn report={report} />
      </Part>
      <DataProfile spec={spec} />
      <Part title="Better defaults">
        <Improve key={workspace.text} spec={spec} measure={measure} onUse={workspace.actions.replaceSpec} />
      </Part>
      <Part title="Repairs">
        <Choice
          label="“Fix all” changes"
          value={repairLevel}
          options={[
            { id: 'data', label: 'what the data leaves no doubt about' },
            { id: 'safe', label: 'only plain mistakes in the spec' },
          ]}
          onChange={(level) => onRepairLevel(level as RepairLevel)}
        />
      </Part>
    </div>
  );
}

function Findings({ findings, workspace }: { findings: RenderDiagnostic[]; workspace: Workspace }) {
  return (
    <ul className="grid gap-3">
      {findings.map((finding, index) => {
        const about = DIAGNOSTIC_CATALOG[finding.code as keyof typeof DIAGNOSTIC_CATALOG];
        return (
          <li key={index}>
            <p>
              {finding.message}{' '}
              <Link to={`/reference/report/${finding.code}`} className="link font-mono text-12 text-ink-2">
                {finding.code}
              </Link>
            </p>
            <p className="mt-0.5 text-ink-2">{(finding.hint ?? about?.whatToDo)?.replace(/;.*$/, '.')}</p>
            {finding.fix && (
              <button type="button" className="button mt-1.5" onClick={() => workspace.actions.fix(finding.fix!)}>
                {fixLabel(finding.fix)}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const fixLabel = (fix: NonNullable<RenderDiagnostic['fix']>) => {
  const [op] = fix;
  const name = op.path.split('/').slice(1).join('.');
  return op.op === 'remove' ? `Remove ${name}` : `${describeChange(op).replace(/^(?:Add|Change to)/, `Set ${name} to`)}`;
};

function Drawn({ report }: { report: AnyRenderReport }) {
  const { evidence } = report;
  if (!evidence) return <p>This chart type doesn’t report what it draws.</p>;
  const { data, labels } = evidence;
  const kinds = Object.entries(evidence.marks.byKind ?? {});
  const facts: [string, string][] = [
    ['Size', `${Math.round(report.size.width)} × ${Math.round(report.size.height)}`],
    ['Marks', kinds.map(([kind, { visible }]) => markName(kind, visible, report.type)).join(', ') || 'none'],
    ['Rows', data.omittedRows ? `${data.inputRows?.toLocaleString('en')}, of which ${data.omittedRows} not shown` : (data.inputRows?.toLocaleString('en') ?? 'none')],
    ...(labels ? ([['Labels', labels.suppressed ? `${labels.drawn} drawn, ${labels.suppressed} left out` : `${labels.drawn} drawn`]] as [string, string][]) : []),
  ];
  return (
    <dl className="grid grid-cols-[88px_1fr] gap-y-1">
      {facts.map(([name, value]) => (
        <div key={name} className="contents">
          <dt className="text-ink-2">{name}</dt>
          <dd className="tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function rangeOf(column: DetailedColumnProfile): string {
  const range = column.type === 'temporal' ? column.temporal.range?.map((time) => new Date(time).toLocaleDateString('en-CA')) : column.type === 'quantitative' ? column.quantitative.range?.map((value) => value.toLocaleString('en')) : null;
  return range ? `${range[0]} to ${range[1]}` : plural(column.nonMissingCardinality, 'value');
}

function DataProfile({ spec }: { spec: AnySpec }) {
  const rows = (spec as { data?: Datum[] }).data;
  const profile = useMemo(() => (rows?.length ? profileData(rows, { sampleSize: 5000 }) : null), [rows]);
  if (!profile) return null;
  return (
    <Part title="The data">
      <div className="overflow-x-auto">
        <table className="w-full text-left tabular-nums" aria-label="Profile of the data">
          <thead className="text-ink-2">
            <tr>
              {['Column', 'Read as', 'Missing', 'Holds'].map((name) => (
                <th key={name} scope="col" className="pb-1 pr-3 font-normal">
                  {name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {profile.columns.map((column) => (
              <tr key={column.field} className="border-t">
                <th scope="row" className="py-1 pr-3 font-mono text-12 font-normal">
                  {column.field}
                </th>
                <td className="py-1 pr-3">{column.type}</td>
                <td className={`py-1 pr-3 ${column.missing ? 'font-semibold' : ''}`}>{column.missing || 'none'}</td>
                <td className="whitespace-nowrap py-1">{rangeOf(column)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Part>
  );
}

const STOPPED: Partial<Record<QualityStopReason, string>> = {
  satisfied: 'There was nothing to improve.',
  'no-actions': 'There is no default that would help.',
  blocked: 'What could help is set in the spec already, and stays yours to change.',
  'no-progress': 'Nothing tried made it better, so the spec stays as it is.',
};

/** Tries other defaults on a hidden copy of the chart, and offers what made it read better. */
function Improve({ spec, measure, onUse }: { spec: AnySpec; measure(): { width: number; height: number }; onUse(spec: unknown): void }) {
  const [result, setResult] = useState<DraftResult | null>(null);

  const improve = () => {
    const { width, height } = measure();
    const container = document.createElement('div');
    container.style.cssText = `position:fixed;left:-99999px;top:0;width:${width}px;height:${height}px`;
    document.body.append(container);
    try {
      const tried = draft(spec, { container, quality: true, repair: false });
      tried.instance?.destroy();
      tried.dashboardInstance?.destroy();
      setResult(tried);
    } finally {
      container.remove();
    }
  };

  const quality = result?.quality;
  if (!quality) {
    return (
      <>
        <p>Tries other settings for whatever the spec leaves open, such as where the legend goes, and keeps what makes the chart easier to read.</p>
        <button type="button" className="button mt-2" onClick={improve}>
          Look for better defaults
        </button>
      </>
    );
  }
  return (
    <div role="status">
      <p>
        {quality.applied.length > 0 ? `${plural(quality.applied.length, 'change')} would help.` : (STOPPED[quality.stopReason] ?? 'No change held up.')}{' '}
        <span className="text-ink-2">It took {plural(quality.renderPasses, 'render pass', 'render passes')}.</span>
      </p>
      {quality.applied.length > 0 && (
        <>
          <ul className="mt-2 grid gap-1">
            {quality.applied.map((action, index) => (
              <li key={index} className="flex gap-2">
                <Icon name="check" size={14} className="mt-0.5 shrink-0" />
                <span>
                  {fixLabel(action.patches)} <span className="text-ink-2">{action.reason}</span>
                </span>
              </li>
            ))}
          </ul>
          <button type="button" className="button mt-2" data-primary onClick={() => onUse(result.spec)}>
            Use {quality.applied.length > 1 ? 'these changes' : 'this change'}
          </button>
        </>
      )}
    </div>
  );
}
