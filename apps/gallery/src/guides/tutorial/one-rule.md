A chart is one JSON object. It has a `type`, a list of `data` rows, and an `encoding` that says which column goes where.

```json
{
  "type": "line",
  "data": [{ "month": "Jan", "users": 4200 }, …],
  "encoding": { "x": { "field": "month" }, "y": { "field": "users" } }
}
```

There are no drawing commands. Change a value, and the chart changes with it. Because it is plain JSON, a program can write it, `validateSpec()` can check it, and a colleague can read it.
