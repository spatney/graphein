A channel is something a column can control. `x` and `y` place a point. In a scatter plot, `color` can show a group and `size` a number, which makes four columns in one picture.

```json
"encoding": {
  "x": { "field": "experience" },
  "y": { "field": "salary" },
  "color": { "field": "team" },
  "size": { "field": "headcount" }
}
```

A channel needs a `field`. It can also have a `type`, a `title` and a `format`.
