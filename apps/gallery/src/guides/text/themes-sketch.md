The same spec can be light, dark, in your own colors, or drawn by hand. The data and the encoding stay as they are.

## Themes

`"theme": "dark"` switches everything at once. An object starts from `base` and replaces only what it names, such as `color.accent`, `color.palette` or `font.family`. The [reference](/reference/theme) lists every value.

![Four colors of its own, drawn by hand](sketched-donut)

## Sketch

`"sketch": true` draws marks with rough strokes and hatching, for drafts and for slides that shouldn't look final. An object sets `roughness`, `fillStyle`, `seed` and more. The same spec gives the same drawing every time, so screenshots don't change by themselves.
