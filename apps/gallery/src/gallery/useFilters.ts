import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { search } from '../lib/search';
import { CAPABILITIES, QUESTIONS, capabilitiesOf } from '../stories/facets';
import { defaultSpec, sheetStories } from '../stories/registry';
import type { Question, Story } from '../stories/types';

export interface Filters {
  query: string;
  asks: string[];
  uses: string[];
  /** One chart type. Set by links from the reference rather than by a control. */
  type: string;
}

export const isSelection = ({ query, asks, uses, type }: Filters) => query !== '' || type !== '' || asks.length + uses.length > 0;

type Capabilities = ReadonlyMap<string, readonly string[]>;

/** Resolves in a spare moment, with a function that says whether there is any of it left. */
const idle = () =>
  new Promise<() => boolean>((resolve) =>
    typeof requestIdleCallback === 'function' ? requestIdleCallback((deadline) => resolve(() => deadline.timeRemaining() > 3), { timeout: 300 }) : setTimeout(() => resolve(() => false), 16),
  );

/** What every example's spec uses. Reading that means building the specs, so it happens in spare moments. */
async function readCapabilities(): Promise<Capabilities> {
  const found = new Map<string, string[]>();
  let hasTime = await idle();
  for (const story of sheetStories) {
    if (!hasTime()) hasTime = await idle();
    await story.load?.();
    found.set(story.id, capabilitiesOf(defaultSpec(story)));
  }
  return found;
}

let reading: Promise<Capabilities> | undefined;

function useCapabilities(): Capabilities | null {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  useEffect(() => {
    let current = true;
    void (reading ??= readCapabilities()).then((value) => current && setCapabilities(value));
    return () => {
      current = false;
    };
  }, []);
  return capabilities;
}

const question = (id: string) => QUESTIONS.find((entry) => entry.id === id)?.label ?? id;

const describe = (story: Story) => ({
  name: story.title,
  text: [story.type, story.group, story.blurb, ...story.asks.map(question), ...(story.tags ?? [])].join(' '),
});

const matches = (story: Story, filters: Filters, capabilities: Capabilities | null) =>
  (filters.asks.length === 0 || filters.asks.some((id) => story.asks.includes(id as Question))) &&
  filters.uses.every((id) => capabilities?.get(story.id)?.includes(id)) &&
  (!filters.type || story.type === filters.type);

export interface Option {
  id: string;
  label: string;
  on: boolean;
  /** How many examples it would leave, given everything else that is chosen. `null` while still counting. */
  count: number | null;
}

const list = (value: string | null, known: { id: string }[]) => (value ?? '').split(',').filter((id) => known.some((entry) => entry.id === id));

/** The filters live in the URL: `#/?for=compare&with=labels&q=rank`. `onChange` is called before the sheet follows. */
export function useFilters(onChange: () => void) {
  const [params, setParams] = useSearchParams();
  const capabilities = useCapabilities();

  const filters = useMemo<Filters>(
    () => ({ query: params.get('q') ?? '', asks: list(params.get('for'), QUESTIONS), uses: list(params.get('with'), CAPABILITIES), type: params.get('type') ?? '' }),
    [params],
  );

  const set = (change: Partial<Filters>) => {
    onChange();
    const next = { ...filters, ...change };
    const entries = { for: next.asks.join(','), with: next.uses.join(','), type: next.type, q: next.query };
    setParams(Object.fromEntries(Object.entries(entries).filter(([, value]) => value)), { replace: true, preventScrollReset: true });
  };

  const toggle = (group: 'asks' | 'uses', id: string) =>
    set({ [group]: filters[group].includes(id) ? filters[group].filter((other) => other !== id) : [...filters[group], id] });

  const { stories, questions, features } = useMemo(() => {
    const found = search(sheetStories, filters.query, describe);
    const count = (other: Filters) => found.filter((story) => matches(story, other, capabilities)).length;
    return {
      stories: found.filter((story) => matches(story, filters, capabilities)),
      questions: QUESTIONS.map(({ id, label }): Option => ({ id, label, on: filters.asks.includes(id), count: filters.uses.length && !capabilities ? null : count({ ...filters, asks: [id] }) })),
      features: CAPABILITIES.map(({ id, label }): Option => ({ id, label, on: filters.uses.includes(id), count: capabilities && count({ ...filters, uses: [...new Set([...filters.uses, id])] }) })),
    };
  }, [filters, capabilities]);

  return {
    filters,
    set,
    toggle,
    questions,
    features,
    /** The examples to show, or `null` while a filter from the URL still needs the specs. */
    stories: filters.uses.length > 0 && !capabilities ? null : stories,
    /** How many there would be if only the text counted, to offer a way out of an empty result. */
    withoutFilters: useMemo(() => search(sheetStories, filters.query, describe).length, [filters.query]),
    total: sheetStories.length,
  };
}

export type FilterState = ReturnType<typeof useFilters>;
