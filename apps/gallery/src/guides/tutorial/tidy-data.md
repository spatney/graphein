Graphein expects one row per observation and one column per variable. Groups don't get columns of their own. Keep one column for the value, and add one that names the group.

```json
[
  { "month": "Jan", "region": "North", "sales": 120 },
  { "month": "Jan", "region": "South", "sales": 90 },
  …
]
```

The `series` channel then splits the rows by that column, gives each group a color and adds a legend. Without it, the chart below has two values for every month and joins them all into one zigzag.
