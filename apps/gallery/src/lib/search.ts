interface Searchable {
  /** What it is called; matches here rank first. */
  name: string;
  /** Everything else worth matching. */
  text: string;
}

const words = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

/** How well an entry matches every word of a query: 0 for not at all, higher for a better place. */
function score(entry: Searchable, query: string[]): number {
  const name = entry.name.toLowerCase();
  const text = entry.text.toLowerCase();
  let total = 0;
  for (const word of query) {
    if (name === word) total += 100;
    else if (name.startsWith(word)) total += 60;
    else if (new RegExp(`[\\s.,(/-]${word.replace(/[^\w]/g, '\\$&')}`).test(` ${name}`)) total += 40;
    else if (name.includes(word)) total += 20;
    else if (text.includes(word)) total += 5;
    else return 0;
  }
  return total;
}

/** Entries that match every word, best first. Ties keep their order; no query keeps everything. */
export function search<T>(entries: readonly T[], query: string, describe: (entry: T) => Searchable): T[] {
  const wanted = words(query);
  if (wanted.length === 0) return [...entries];
  return entries
    .map((entry, index) => ({ entry, index, points: score(describe(entry), wanted) }))
    .filter(({ points }) => points > 0)
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map(({ entry }) => entry);
}
