import { useMemo } from 'react';
import type { AnySpec } from 'graphein';
import { CopyButton } from '../ui/CopyButton';
import { highlight } from '../ui/highlight';
import { codeFor, PLATFORMS, type Platform } from './code';

interface CodePanelProps {
  spec: AnySpec | null;
  platform: Platform;
  onPlatform(platform: Platform): void;
}

export function CodePanel({ spec, platform, onPlatform }: CodePanelProps) {
  const { install } = PLATFORMS.find(({ id }) => id === platform)!;
  const html = useMemo(() => (spec ? highlight(codeFor(platform, spec, { short: true }), 'ts') : ''), [platform, spec]);
  if (!spec) return <p className="p-4 text-ink-2">The code appears once the spec can be drawn.</p>;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-11 items-center justify-between gap-3 py-1 pl-4 pr-2">
        <div role="radiogroup" aria-label="Where the code runs" className="flex gap-4 text-13">
          {PLATFORMS.map(({ id, label }) => (
            <label key={id} className="flex items-center gap-1.5">
              <input type="radio" name="platform" checked={id === platform} onChange={() => onPlatform(id)} />
              {label}
            </label>
          ))}
        </div>
        <CopyButton text={() => codeFor(platform, spec)}>Copy code</CopyButton>
      </div>
      <pre className="syntax min-h-0 flex-1 overflow-auto px-4 pb-4" tabIndex={0} role="region" aria-label="Code">
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
      <div className="flex shrink-0 items-center justify-between gap-3 border-t py-1 pl-4 pr-2">
        <code className="truncate font-mono text-12 text-ink-2">{install}</code>
        <CopyButton text={install} icon>
          Copy install command
        </CopyButton>
      </div>
    </div>
  );
}
