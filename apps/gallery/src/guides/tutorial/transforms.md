Charts draw the rows they are given. Two rows for the same category are two bars, not their sum. A `transform` adds them up first.

```json
"transform": [
  {
    "aggregate": [{ "op": "sum", "field": "amount", "as": "total" }],
    "groupby": ["category"]
  }
]
```

The result has one row per category and a new column, `total`. The encoding has to point at that column.
