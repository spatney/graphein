const ownerCounters = new WeakMap<object, Map<string, number>>();
const globalCounters = new Map<string, number>();

export function nextDomId(kind: string, owner?: object): string {
  const counters = owner
    ? ownerCounters.get(owner) ?? new Map<string, number>()
    : globalCounters;
  if (owner && !ownerCounters.has(owner)) ownerCounters.set(owner, counters);
  const next = (counters.get(kind) ?? 0) + 1;
  counters.set(kind, next);
  return `graphein-${kind}-${next}`;
}
