How a chart reads is part of its spec: the titles, the number formats, where the legend goes and which colors it uses.

## Numbers and dates

Put a `format` on the channel that has the values. Ticks, labels, tooltips and table cells all follow it.

- `,d` groups whole numbers: 1,280,000
- `$,.0f` writes dollars: $1,280,000
- `.0%` writes a share: 0.42 becomes 42%
- `%b %Y` writes a month: Jun 2024

![A percent axis, a legend below, and a color for each result](percent-axis)

An axis leaves out decimals that none of its ticks has. `axes.y.format` gives it a format of its own.

## In another language

`"locale": "de-DE"` on a chart or a dashboard writes numbers, currencies and months the German way. The formats stay as they are: `€,.2f` reads 1.234,50 € and `%b %Y` reads Jan. 2024. [This example](/charts/line-languages) switches between six languages.

## Titles and legends

`title` takes text, or an object with `text` and `subtitle`. A channel's own `title` names its axis. `legend` takes an object with a `position`, or `false` to leave it out.

## Colors

`palette` takes the name of a palette, such as `colorblind`, a list of colors, or a color for each value. A map such as `{ "Won": "green", "Lost": "#dc2626" }` keeps a status the same color in every chart. To change more than that, `theme` replaces only the parts you name and keeps the rest.

```json
{
  "theme": {
    "base": "light",
    "color": { "accent": "#0d9488", "palette": ["#0d9488", "#2563eb"] }
  }
}
```
