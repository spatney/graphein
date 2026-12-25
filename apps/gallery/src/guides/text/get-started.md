Graphein turns one JSON object, called a spec, into a finished chart. This page puts a first chart on a web page, in React, in a file, and in the hands of a coding agent.

## In a web page

```bash
npm install graphein
```

Give an element a height and draw into it.

```ts
import { render } from 'graphein';

// <div id="chart" style="height: 360px"></div>
const chart = render('#chart', {
  type: 'bar',
  data: [
    { quarter: 'Q1', revenue: 240 },
    { quarter: 'Q2', revenue: 310 },
    { quarter: 'Q3', revenue: 280 },
    { quarter: 'Q4', revenue: 360 },
  ],
  encoding: { x: { field: 'quarter' }, y: { field: 'revenue' } },
  title: 'Revenue by quarter',
});
```

![Four rows and two channels are enough](first-chart)

`chart.update(spec)` moves it to another spec, `chart.report()` says how it turned out, and `chart.destroy()` takes it off the page. The package has no dependencies.

## In React

```bash
npm install graphein @graphein/react
```

```ts
import { Chart } from '@graphein/react';

export function Revenue({ spec }) {
  return (
    <div style={{ height: 360 }}>
      <Chart spec={spec} />
    </div>
  );
}
```

- `<Chart>` fills its parent. Give it a new spec and the marks move to it. The same content written inline again redraws nothing.
- `<Dashboard>` does the same for a page of charts.
- `onReady` hands over the chart instance, for zooming, streaming rows and exporting.
- `useChart(spec)` returns a ref for an element of your own, and `useSelection` reads a selection as state.

![A dashboard drawn by the `<Dashboard>` component](react-dashboard)

For server components and static sites, `<StaticChart>` writes plain SVG and sends no JavaScript to the browser.

```ts
import { StaticChart } from '@graphein/react/static';

export default async function Page() {
  return <StaticChart spec={{ type: 'bar', data: await sales(), encoding }} width={640} height={320} />;
}
```

![The first chart again, as SVG from `<StaticChart>`](static-chart)

## On a server

```bash
npm install graphein @graphein/node
```

```ts
import { writeFileSync } from 'node:fs';
import { renderChart, renderToSVG } from '@graphein/node';

const { png, report } = renderChart(spec, { width: 820, height: 460 });
writeFileSync('chart.png', png);

const { svg } = renderToSVG(spec, { width: 820, height: 460 });
writeFileSync('chart.svg', svg);
```

This needs no browser. PNG suits email and chat, SVG suits documents. Pass `fonts` with the path of a font file to measure text with the font your page uses. Where native modules can't load, as in an edge function, `renderToSVG` from `graphein` itself does the job.

## From an agent

`graphein-mcp` gives a coding agent tools to draw, check and repair charts.

```json
{
  "mcpServers": {
    "graphein": { "command": "npx", "args": ["-y", "graphein-mcp"] }
  }
}
```

The [Agents](/agents) page has the setup for each client, and a console to try the tools.

## Next

[The tutorial](/guides/tutorial/one-rule) teaches specs by changing them, one idea at a time. Or [pick an example](/) and start from there.
