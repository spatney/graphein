An agent makes a chart the way it writes code: a draft first, then checks, then fixes. Graphein has the checks built in.

## Check before drawing

`validateSpec(spec)` finds mistakes without drawing anything. Each finding says where it is, and many come with a `fix`, a JSON Patch that corrects it. `repairSpec(spec)` applies the fixes that leave no doubt.

```ts
import { repairSpec, validateSpec } from 'graphein';

const { valid, errors, warnings } = validateSpec(spec);
const { spec: fixed, appliedDetails, remaining } = repairSpec(spec);
```

With `{ level: 'data' }` it reads the rows as well, and corrects a misspelled column to the closest one there is. Every change comes with a reason.

An agent may fall back on a library it knows better. `repairSpec` turns specs for Vega-Lite, Chart.js, Plotly, ECharts and Highcharts into Graphein specs, and names what it could not carry over.

## Start from the data

`recommendChart(rows)` ranks the chart types that fit some rows and gives a spec for each. `recommendDashboard(rows)` makes a whole page. Both say what they assumed.

## Check after drawing

`chart.report()` says what was drawn, without a screenshot: how many marks, which labels were cut, which colors are too faint. `report.ok` is false when there is something to look at. Keeping a warning can be right, as long as the agent knows why it does.

![This chart's report has nothing to add](agent-draft)

## All of it in one call

`draft(spec, { container: '#app' })` repairs, checks, draws and reports. Over MCP the same loop is the `render_chart` tool, which you can try on the [Agents](/agents) page.
