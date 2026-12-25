You describe what a chart shows, and Graphein works out how to draw it: scales, axes, marks, legend, labels, a description in words, and a report on the result.

## What goes into a spec

Most charts need three things.

- `type` is the kind of chart.
- `data` is a list of rows: one per observation, with a column for each variable.
- `encoding` says which column goes where. `x` and `y` set the position, and `series` splits the rows into groups, so the data never has to be pivoted first.

![Twelve rows with a month, a region and sales](tidy-sales)

Whether a column holds numbers, dates or names is read from the data. Set a channel's `type` where that could go wrong. The usual case is a column of years, which look like numbers: `{ "field": "year", "type": "temporal" }`.

## From spec to chart

Check the spec, draw it, then ask the chart how it turned out.

```ts
import { render, validateSpec } from 'graphein';

const { valid, errors } = validateSpec(spec);
if (!valid) throw new Error(errors[0].message);

const chart = render('#app', spec);
const report = chart.report();
```

The report says what was drawn and what was not: labels that were cut short, marks outside the axes, colors too faint to see. It needs no screenshot, so a test or an agent can read it.

`chart.update(nextSpec)` moves the marks to their new places instead of starting over.
