import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { listChartTypes, starterSpec, type ChartSpec } from 'graphein';
import { ChartCanvas } from '../components/chart/ChartCanvas';
import { Page, PageHeader } from '../components/ui/Page';
import { Button, Card, Chip, SectionHeader, SpectrumBar } from '../components/ui/primitives';
import { CopyButton } from '../components/ui/CopyButton';
import { CodeBlock } from '../components/ui/CodeBlock';
import { fullSpecJson } from '../lib/chart';
import { stashForPlayground } from '../lib/playground';

interface TypeCard {
  type: string;
  purpose: string;
  requiredChannels: string[];
  spec: ChartSpec;
  json: string;
}

function ChartTypeCard({ item }: { item: TypeCard }) {
  const navigate = useNavigate();
  return (
    <Card as="article" className="flex min-h-full flex-col overflow-hidden">
      <div className="gx-stage h-52 border-b border-border p-3">
        <ChartCanvas spec={item.spec} />
      </div>
      <div className="flex flex-1 flex-col gap-4 p-4">
        <div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-mono text-lg font-semibold text-text">{item.type}</h3>
            <Chip tone="accent">{item.requiredChannels.length || 'data'} required</Chip>
          </div>
          <p className="mt-2 text-sm leading-relaxed text-muted">{item.purpose}</p>
        </div>
        <div>
          <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-faint">
            Required channels / fields
          </div>
          <div className="flex flex-wrap gap-1.5">
            {item.requiredChannels.length > 0 ? (
              item.requiredChannels.map((channel) => (
                <Chip key={channel} className="font-mono">
                  {channel}
                </Chip>
              ))
            ) : (
              <Chip>inline data</Chip>
            )}
          </div>
        </div>
        <div className="mt-auto flex flex-wrap gap-2">
          <CopyButton value={item.json} label="Copy JSON" copiedLabel="Copied JSON" />
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              stashForPlayground(item.spec);
              navigate('/playground');
            }}
          >
            Try in Playground →
          </Button>
        </div>
      </div>
    </Card>
  );
}

export function AgentApis() {
  const [query, setQuery] = useState('');
  const cards = useMemo<TypeCard[]>(
    () =>
      listChartTypes().map((info) => {
        const spec = starterSpec(info.type);
        return {
          type: info.type,
          purpose: info.purpose,
          requiredChannels: info.requiredChannels,
          spec,
          json: fullSpecJson(spec),
        };
      }),
    [],
  );
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return cards;
    return cards.filter((item) =>
      [item.type, item.purpose, item.requiredChannels.join(' ')].some((value) =>
        value.toLowerCase().includes(needle),
      ),
    );
  }, [cards, query]);

  return (
    <Page wide>
      <PageHeader
        kicker="Agent APIs"
        title="Chart Types as Live Starter Specs"
        blurb="listChartTypes() exposes every chart family, required channel set, and a valid starterSpec() so agents and developers can discover Graphein without reading the generated schema."
      />

      <div className="grid gap-5 lg:grid-cols-[0.9fr_1.1fr]">
        <Card className="p-4 sm:p-5" as="section">
          <SectionHeader
            eyebrow="Templates"
            title={`${cards.length} starter specs from core`}
            lead="Each card below is rendered from starterSpec(type), can be copied as full JSON, and can be handed straight to the Visual Playground."
          />
          <div className="mt-5 grid gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border bg-surface-2 p-3">
              <div className="font-display text-2xl font-semibold text-text">{cards.length}</div>
              <div className="text-xs uppercase tracking-wide text-faint">types listed</div>
            </div>
            <div className="rounded-xl border border-border bg-surface-2 p-3">
              <div className="font-display text-2xl font-semibold text-text">valid</div>
              <div className="text-xs uppercase tracking-wide text-faint">starterSpec()</div>
            </div>
            <div className="rounded-xl border border-border bg-surface-2 p-3">
              <div className="font-display text-2xl font-semibold text-text">copy</div>
              <div className="text-xs uppercase tracking-wide text-faint">JSON handoff</div>
            </div>
          </div>
          <SpectrumBar className="mt-5" />
        </Card>

        <CodeBlock
          code={`import { listChartTypes, starterSpec } from 'graphein';

const types = listChartTypes();
const spec = starterSpec(types[0].type);`}
          lang="ts"
          title="agent-facing discovery loop"
          maxHeight={260}
        />
      </div>

      <Card className="mt-7 p-4 sm:p-5" as="section">
        <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <SectionHeader
            eyebrow="Browser"
            title="Render, Copy, Then Iterate"
            lead="Search by type, purpose, or required channel. The rendered preview is live, not a static screenshot."
          />
          <label className="w-full md:w-80">
            <span className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-faint">
              Search chart types
            </span>
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="sankey, filter, series…"
              className="w-full rounded-xl border border-border bg-surface-2 px-3 py-2 font-mono text-sm text-text outline-none transition placeholder:text-faint focus:border-accent"
            />
          </label>
        </div>
        <div className="mt-6 grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((item) => (
            <ChartTypeCard key={item.type} item={item} />
          ))}
        </div>
        {filtered.length === 0 && (
          <p className="mt-6 rounded-xl border border-border bg-surface-2 p-4 text-sm text-muted">
            No chart types matched that query.
          </p>
        )}
      </Card>
    </Page>
  );
}
