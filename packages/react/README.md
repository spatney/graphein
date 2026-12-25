# @graphein/react

> The React wrapper for [Graphein](https://github.com/spatney/graphein) — a beautiful,
> high-performance, **agent-first** data visualization library.

Install alongside `react` (18+, a peer dependency):

```bash
npm install @graphein/react react
```

```tsx
import { Chart } from '@graphein/react';
import type { ChartSpec } from 'graphein';

const spec: ChartSpec = {
  type: 'bar',
  data: [
    { quarter: 'Q1', revenue: 240 },
    { quarter: 'Q2', revenue: 310 },
    { quarter: 'Q3', revenue: 280 },
    { quarter: 'Q4', revenue: 360 },
  ],
  encoding: { x: { field: 'quarter' }, y: { field: 'revenue' } },
};

export function Dashboard() {
  return (
    <div style={{ height: 360 }}>
      <Chart spec={spec} />
    </div>
  );
}
```

`<Chart spec={…} />` renders into a fill-by-default container; pass a new `spec`
to update in place, and it tears down on unmount. A new object with the same content
is recognized and skipped, so a spec written inline in JSX doesn't redraw the chart
on every parent render. `<Chart>` and `<Dashboard>` forward ordinary `<div>` props
and refs. For headless control over your own element, use the `useChart(spec)` hook
(returns a ref to attach).

The instance that `onReady` provides can also zoom (`zoomTo`), stream rows
(`append`) and export what is on screen (`toSVG`, `toPNG`, `toCSV`).

## Smaller bundles

`<Chart>` can draw every chart type, so it brings them all. When an app knows which ones it
uses, build the component from those and a bundler leaves the rest out, which more than
halves the download:

```tsx
import { bar, createRender, line } from 'graphein/slim';
import { createChart } from '@graphein/react/slim';

export const Chart = createChart(createRender([bar, line]));
```

`createDashboard(createRenderDashboard([...]))` does the same for pages.

## Server components and static pages

`<Chart>` is a client component. `<StaticChart>` renders to inline SVG with no
client JavaScript:

```tsx
import { StaticChart } from '@graphein/react/static';

export default async function Page() {
  return <StaticChart spec={{ type: 'bar', data: await sales(), encoding }} width={640} height={360} />;
}
```

Selection state is safe under React 18 concurrency: `useSelection` subscribes via
`useSyncExternalStore`, changing only the shared `store` does not drop the next
spec update, and forwarded refs point at the host `<div>` while `onReady` exposes
the Graphein chart/dashboard instance.

## Documentation

- [README](https://github.com/spatney/graphein#readme)
- [Agent Guide](https://github.com/spatney/graphein/blob/main/docs/agent-guide.md)
- [Spec Reference](https://github.com/spatney/graphein/blob/main/docs/spec-reference.md)

MIT © Sachin Patney
