import type { AnyRenderReport } from 'graphein';
import { Chip } from '../ui/primitives';

function Stat({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="flex flex-col">
      <span className="font-display text-lg font-semibold tabular-nums text-text">{value}</span>
      <span className="text-[11px] uppercase tracking-wide text-faint">{label}</span>
    </div>
  );
}

const SEV_TONE = { error: 'err', warning: 'warn', info: 'neutral' } as const;
const TEXT_DIAGNOSTICS = new Set([
  'text-clipped',
  'label-collision',
  'text-occluded',
  'too-many-categories',
  'truncated-baseline',
  'labels-suppressed',
]);

/** Renders a chart's vision-free RenderReport — the agent self-critique. */
export function ReportPanel({ report }: { report: AnyRenderReport | null }) {
  if (!report) {
    return <p className="text-sm text-faint">No render report for this visual.</p>;
  }
  const textDiagnostics = report.diagnostics.filter((d) => TEXT_DIAGNOSTICS.has(d.code));
  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <Chip tone={report.ok ? 'ok' : 'warn'}>
          {report.ok ? '✓ no warnings' : '⚠ needs attention'}
        </Chip>
        <span className="font-mono text-xs text-faint">report()</span>
      </div>
      <div className="grid grid-cols-4 gap-3 rounded-xl border border-border bg-surface-2 px-4 py-3">
        <Stat label="visible marks" value={report.evidence?.marks.visible ?? 'unobserved'} />
        <Stat label="drawn marks" value={report.evidence?.marks.drawn ?? 'unobserved'} />
        <Stat label="omitted rows" value={report.evidence?.data.omittedRows ?? 'unobserved'} />
        <Stat label="type" value={report.type} />
      </div>
      {report.evidence && (
        <div className="rounded-xl border border-border bg-surface-2 p-3 text-xs text-muted">
          <p>
            {report.evidence.data.inputRows} effective input rows · representation: <span className="font-mono">{report.evidence.data.representation}</span>
            {' · '}{report.evidence.data.representedRows ?? 'unobserved'} represented rows
          </p>
          <p className="mt-1">
            Evidence coverage: marks {report.evidence.coverage.marks}, data {report.evidence.coverage.data}, geometry {report.evidence.coverage.geometry}, text {report.evidence.coverage.text}
          </p>
          {!!report.evidence.data.deferredRows && (
            <p className="mt-1">{report.evidence.data.deferredRows} rows remain available through scrolling/windowing; they are deferred, not omitted.</p>
          )}
          {report.evidence.data.representation === 'literal' && (
            <p className="mt-1">The literal value does not consume input rows.</p>
          )}
          <p className="mt-1">
            {report.evidence.labels?.drawn ?? 'unobserved'} drawn labels · {report.evidence.labels?.requiredSuppressed ?? 'unobserved'} identifying labels suppressed
            {report.evidence.data.reducedRows ? ` · ${report.evidence.data.reducedRows} observations reduced at draw time` : ''}
          </p>
          <p className="mt-1 text-faint">Logical marks are not rows or unoccluded pixels. Legacy markCount: {report.markCount}.</p>
        </div>
      )}
      {report.diagnostics.length > 0 && (
        <ul className="space-y-1.5">
          {report.diagnostics.map((d, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              <Chip tone={SEV_TONE[d.severity]}>{d.severity}</Chip>
              <span className="text-muted">
                <span className="font-mono text-xs text-faint">{d.code}</span> — {d.message}
                {d.path && <span className="ml-1 font-mono text-xs text-faint">{d.path}</span>}
                {d.fix && d.fix.length > 0 && (
                  <Chip tone="accent" className="ml-1.5 align-middle">
                    {d.action?.kind === 'semantic' ? 'caller decision' : 'suggested patch'}
                  </Chip>
                )}
                {d.hint && <span className="mt-0.5 block text-xs italic text-faint">hint: {d.hint}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      {textDiagnostics.length > 0 && (
        <div className="rounded-xl border border-border bg-surface-2 p-3">
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">
            Text and readability diagnostics
          </div>
          <ul className="space-y-1.5">
            {textDiagnostics.map((d, i) => (
              <li key={`${d.code}-${i}`} className="flex items-start gap-2 text-sm">
                <Chip tone={SEV_TONE[d.severity]}>{d.severity}</Chip>
                <span className="text-muted">
                  <span className="font-mono text-xs text-faint">{d.code}</span> — {d.message}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
