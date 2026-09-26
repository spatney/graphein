/** Spread label centres while preserving caller order. */
export function spreadCenters(ideal: number[], minGap: number, top: number, bottom: number): number[] {
  const ordered = ideal.map((y, i) => ({ i, y })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i].y < ordered[i - 1].y + minGap) ordered[i].y = ordered[i - 1].y + minGap;
  }
  const last = ordered[ordered.length - 1];
  if (last && last.y > bottom) {
    const shift = last.y - bottom;
    for (const item of ordered) item.y -= shift;
  }
  if (ordered.length && ordered[0].y < top) {
    let prev = top - minGap;
    for (const item of ordered) {
      item.y = Math.max(item.y, prev + minGap);
      prev = item.y;
    }
  }
  const out = new Array<number>(ideal.length);
  for (const item of ordered) out[item.i] = item.y;
  return out;
}
