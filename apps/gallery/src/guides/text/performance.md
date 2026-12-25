Charts with a few thousand rows need no thought. For larger ones, this is what Graphein does on its own, and what the spec can do.

## What happens on its own

- Rows are read into columns once, and later draws work from those.
- Lines and areas draw only the points that change a pixel. Hover still knows every row, and zooming in brings the others back.
- Dense scatter plots and heatmaps are drawn by the pixel instead of by the mark.
- Hover is painted on a layer of its own, so it takes as long for a hundred rows as for a million.
- Tables keep only the rows in view on the page.

[A dense signal](/charts/line-dense-lttb) shows it with a line.

## Draw what the question needs

If the question is about months, add the rows up by month first. The chart is quicker to draw, and easier to read.

```json
[
  { "timeUnit": "month", "field": "timestamp", "as": "month" },
  { "aggregate": [{ "op": "mean", "field": "latency", "as": "latency" }], "groupby": ["month"] }
]
```

![A day of readings, one every 15 minutes](dense-line)

`"animation": false` skips the entrance, which helps on pages with many charts.

## Ship fewer chart types

`render` can draw every type, because a spec that comes from an agent may ask for any of them. That is about 300 KB compressed. A page that knows its types names them, and the bundler leaves out the rest.

```ts
import { bar, createRender, line } from 'graphein/slim';

const render = createRender([bar, line]); // about 135 KB compressed
```

`createRenderDashboard` does the same for pages. A spec of another type draws a note instead, and its report says so.

## Without a browser

`@graphein/node` draws PNG and SVG on a server. [Get started](/guides/get-started) shows how.
