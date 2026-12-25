A chart draws one mark per row. When the rows are finer than the question, or shaped differently, the spec can say what to do with them. Your own data is left alone.

## Add rows up on the way

`aggregate` on a channel puts the rows together that agree on everything else. With an `x` of `region`, `"y": { "field": "sales", "aggregate": "sum" }` draws a bar per region. `mean`, `median`, `count` and [a dozen others](/reference/bar/encoding.y.aggregate) work the same way.

## One step at a time

`transform` is for anything more. It is a list of steps, and each hands its rows to the next. A step has one operator.

- `parse` reads numbers and dates that came as text, such as `"$1,200"`.
- `filter` keeps the rows that match.
- `aggregate` groups rows and adds them up, averages them or counts them.
- `bin` sorts numbers into ranges.
- `timeUnit` rounds dates down to a month, a week or a day.
- `fold` turns columns into rows.
- `calculate` adds a column from an expression.

```json
[
  { "filter": { "field": "sales", "gt": 100 } },
  { "aggregate": [{ "op": "sum", "field": "sales", "as": "sales" }], "groupby": ["region"] },
  { "calculate": "round(sales / 1000, 1)", "as": "salesK" }
]
```

![Filtered, added up per region, then marked](filter-and-aggregate)

## From wide to tidy

Spreadsheets often have a column per group. `fold` repeats each row once for every column you name. That turns `West`, `East` and `Central` into a `region` column, which `series` can use.

![Three columns folded into three lines](fold-columns)

The [reference](/reference/transform) lists what every step takes.
