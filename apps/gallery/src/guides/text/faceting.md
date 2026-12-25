`facet` splits one chart into a grid of panels, one for each value of a column. The panels share their scales, so a line in one can be compared with a line in another.

![One panel per region, all on the same axes](four-panels)

## One spec, not four

Set `"facet": { "field": "region" }` on a line, area, bar or scatter chart. Add `columns` to choose how many panels stand side by side. There is no need to split the data, or to write a spec for each group.

## Panels that measure different things

`"yScale": "independent"` gives every panel a scale of its own. That suits measures with different units, one per panel. Heights can't be compared across panels then, only shapes. [Every column in its own panel](/charts/line-wide-metrics) shows it with a table that has a column per measure.

## When it helps

- Lines cross so often that none can be followed.
- Readers should compare shapes rather than exact values.
- Color is needed for something else. It can then show a second grouping inside each panel.

When readers want to pick one group themselves, use a [filter](/guides/interactivity) instead.
