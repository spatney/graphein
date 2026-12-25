A `format` on a channel decides how its values are written: on the axis, in labels and in tooltips. The data stays as it is.

- `$,.0f` writes 1280000 as $1,280,000
- `.0%` writes 0.42 as 42%
- `%b %Y` writes a date as Jan 2024

The months below are text such as `"2024-01"`. They are read as dates because the `x` channel says `"type": "temporal"`.
