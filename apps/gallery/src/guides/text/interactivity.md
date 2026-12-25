A selection is data, like the rest of the spec. One chart or filter publishes it under a name. Others use it to leave out rows, or to dim the ones that don't match. Nothing needs a callback.

## Publish and use

`params` publishes clicks and drags on a chart. The five filters, `dropdown`, `list`, `search`, `range` and `dateRange`, publish what the reader picks.

```json
{
  "params": [{ "name": "picked", "select": { "type": "point", "fields": ["region"] } }],
  "highlight": { "param": "picked" },
  "filter": [{ "param": "region" }]
}
```

![Pick a region, and the figure and the chart follow](linked-views)

## Charts on their own

Charts that aren't on a dashboard can share selections too. Give them the same store.

```ts
import { createSelectionStore, render } from 'graphein';

const store = createSelectionStore();
render('#source', sourceSpec, { store });
render('#target', targetSpec, { store });
```
