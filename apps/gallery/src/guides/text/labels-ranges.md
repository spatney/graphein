Print a value on its mark, show a range instead of a point, and say how sure a number is. Each takes one option or one more column.

## Labels

`"labels": true` prints values on lines, areas, bars and points. A label that would cover another, or that doesn't fit its bar, is left out, and the report says how many were.

- `{ "points": "last", "content": "series" }` names each line at its end and drops the legend.
- `{ "totals": true }` prints the sum of each stack.
- `encoding.label` prints another column, such as the name of each point in a scatter plot.

![Sorted bars with their values](ranked-labels)

## Ranges

Add `encoding.y2`, and a bar or an area reaches from `y` to `y2` instead of starting at zero. Salary bands, daily highs and lows, and time windows are all ranges. [Salary bands](/charts/bar-salary-bands) is an example with bars.

## Uncertainty

`yMin` and `yMax` are the bounds of an interval. Lines and areas shade it, bars and points draw error bars, and the tooltip states it. Rows without bounds are drawn without them, so one line can hold the past and a forecast.

![Four months of sales, then three of forecast](forecast-interval)
