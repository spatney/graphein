import { EvidenceLedger, type RenderEvidence } from '../../render/evidence';

/** Add counters, but do not conflate repeated row participation across views with unique source rows. */
export function mergeRenderEvidence(items: readonly RenderEvidence[], inputRows = 0): RenderEvidence {
  const ledger = new EvidenceLedger();
  ledger.reset({ width: 0, height: 0 }, inputRows);
  const result = ledger.snapshot();
  result.data.representation = 'derived';
  const areas = ['marks', 'geometry', 'colors', 'text', 'textContrast'] as const;
  for (const area of areas) result.coverage[area] = items.length && items.every((e) => e.coverage[area] === 'complete') ?
    'complete' : items.some((e) => e.coverage[area] !== 'none') ? 'partial' : 'none';
  const samples = new Map<string, typeof result.colors.samples[number]>();
  for (const item of items) {
    result.marks.drawn += item.marks.drawn;
    result.marks.visible += item.marks.visible;
    result.marks.segments += item.marks.segments;
    for (const [kind, count] of Object.entries(item.marks.byKind)) {
      const key = kind as keyof typeof result.marks.byKind;
      const combined = result.marks.byKind[key] ?? (result.marks.byKind[key] = { drawn: 0, visible: 0 });
      combined.drawn += count.drawn;
      combined.visible += count.visible;
    }
    result.geometry.nonFinite += item.geometry.nonFinite;
    result.geometry.clipped += item.geometry.clipped;
    result.colors.truncated ||= item.colors.truncated;
    for (const sample of item.colors.samples) {
      const key = `${sample.color}|${sample.opacity}|${sample.background ?? ''}|${sample.intentionalDim ?? false}|${sample.boundary?.color ?? ''}|${sample.boundary?.opacity ?? ''}|${sample.boundary?.width ?? ''}`;
      const existing = samples.get(key);
      if (existing) existing.count += sample.count;
      else if (samples.size < 64) samples.set(key, { ...sample });
      else { result.colors.truncated = true; result.coverage.colors = 'partial'; }
    }
    if (item.labels) {
      result.labels ??= { drawn: 0, suppressed: 0, requiredSuppressed: 0, contrastChecked: 0 };
      result.labels.drawn += item.labels.drawn;
      result.labels.suppressed += item.labels.suppressed;
      result.labels.requiredSuppressed += item.labels.requiredSuppressed;
      result.labels.contrastChecked += item.labels.contrastChecked;
    }
  }
  result.colors.samples = [...samples.values()];
  return result;
}
