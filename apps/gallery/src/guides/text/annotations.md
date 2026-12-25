Add what the data can't say by itself: the target, the healthy range, the moment of a release.

## Lines, bands and points

`annotations` is a list. A `line` needs a `value`, a `band` needs `from` and `to`, and a `point` needs `x` and `y`. They are measured on the y-axis unless `"axis": "x"` says otherwise.

```json
[
  { "type": "line", "value": 220, "label": "Limit" },
  { "type": "band", "from": 160, "to": 200, "label": "Healthy" },
  { "type": "point", "x": "2024-06-01T04:00:00", "y": 235, "label": "Release" }
]
```

![A limit, a healthy range and a marked release](annotated-latency)

## Marked for you

`"insights": true` labels the highest and the lowest point of a line, area or bar chart with one series. `"trendline": true` fits a straight line in a line, area or scatter chart, one for each series.

## Fits and forecasts

Give `trendline` a `method` when a straight line is the wrong shape. Graphein fits it to the rows it draws, so a spec never holds coefficients worked out by hand.

- `linear`, `polynomial`, `exponential`, `logarithmic` and `power` are formulas. With them, `confidence` shades an interval and `forecast` continues past the data.
- `loess` and `movingAverage` follow the data without a formula, so they can't be continued.

A forecast is only as good as its shape. Print R² with `"label": true`, and continue by a small part of the range you have.

![A straight fit, its interval, and a few steps ahead](fitted-trend)
