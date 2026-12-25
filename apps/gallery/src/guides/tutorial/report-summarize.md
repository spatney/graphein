`chart.report()` tells you how a drawn chart turned out: how much was drawn, which labels were cut, which colors are too faint. `report.ok` is true when there is nothing to look at. `summarize(spec)` writes one sentence about the data, which works as alt text.

A chart can pass every check and still show too much. The one below has four products where two would make the point. A `filter` keeps the rows you name.

```json
"transform": [
  { "filter": { "field": "product", "oneOf": ["Alpha", "Beta"] } }
]
```
