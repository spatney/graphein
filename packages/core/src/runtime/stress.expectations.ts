import type { RenderDiagnostic } from './report';
import type { StressDiagnosticExpectation } from './stress.coverage';

/** Consume only a declared, bounded exception for the exact diagnostic/view/details. */
export function consumeExpectedDiagnostic(allowances: StressDiagnosticExpectation[], diagnostic: RenderDiagnostic): boolean {
  const allowance = allowances.find((item) => item.max > 0 &&
    item.code === diagnostic.code &&
    (item.scope ? item.scope === diagnostic.details?.scope : item.viewId === diagnostic.details?.viewId) &&
    (item.maxAffected == null || (typeof diagnostic.details?.count === 'number' && diagnostic.details.count <= item.maxAffected)) &&
    Object.entries(item.details ?? {}).every(([key, value]) => diagnostic.details?.[key] === value));
  if (!allowance) return false;
  allowance.max -= 1;
  (allowance as StressDiagnosticExpectation & { observed?: number }).observed =
    ((allowance as StressDiagnosticExpectation & { observed?: number }).observed ?? 0) + 1;
  return true;
}

export function missingRequiredDiagnostics(allowances: StressDiagnosticExpectation[]): string[] {
  return allowances
    .filter((item) => item.required && ((item as StressDiagnosticExpectation & { observed?: number }).observed ?? 0) === 0)
    .map((item) => `${item.viewId ? `${item.viewId} ` : item.scope ? `${item.scope} ` : ''}${item.code}${item.details ? ` ${JSON.stringify(item.details)}` : ''}: ${item.reason}`);
}
