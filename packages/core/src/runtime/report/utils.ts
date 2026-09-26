import type { RGBA } from '../../types';
import { parseColor } from '../../color';
import type { RenderDiagnostic } from './types';

export function rgba(input: string | undefined): RGBA | null {
  return input ? parseColor(input) : null;
}

export function round(n: number): number {
  return Math.round(n * 100) / 100;
}

export function withAction(d: RenderDiagnostic): RenderDiagnostic {
  const paths = d.fix?.map((f) => f.path) ?? (d.path ? [d.path] : []);
  const semantic = d.code === 'marks-clipped' || d.code === 'truncated-baseline' ||
    d.code === 'unrepresented-data' || paths.some((p) => p.startsWith('/data') || p.includes('/scale/'));
  const changesExisting = d.fix?.some((patch) => patch.op !== 'add') === true;
  return {
    ...d,
    ...(d.path == null && paths.length ? { path: paths[0] } : {}),
    ...(d.action ? {} : { action: { kind: semantic ? 'semantic' : 'presentation',
      safety: semantic || changesExisting ? 'requires-review' : 'default-only', paths } as RenderDiagnostic['action'] }),
  };
}
