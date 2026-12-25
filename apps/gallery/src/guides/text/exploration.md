A chart can answer the reader's next question too. These options work the same in a single chart and on a dashboard.

## Zoom and pan

With `"zoom": true` on a line, area or scatter chart, readers scroll or pinch into the x-axis, drag along it, and double-click to go back. Detail that was merged to draw quickly comes back as they get closer. With `{ "fitY": true }` the y-axis follows what is in view.

## Brush a range

An `interval` selection turns a drag into a named range. Another chart can zoom to it with `zoom.param`, and anything can filter by it. Here the lower chart publishes `period`, the line zooms to it, and the figure adds it up.

![Drag across the lower chart](brush)

## Stream rows

`chart.append()` adds rows without sending the rest again. Slow feeds glide along, and fast ones are drawn as they come. `maxRows` drops the oldest rows.

```ts
const chart = render('#app', spec);

socket.onmessage = (event) => {
  chart.append([JSON.parse(event.data)], { maxRows: 5000 });
};
```

## Take it along

Exports hold what is on screen, with the current zoom and filters.

```ts
const svg = chart.toSVG();
const png = await chart.toPNG({ scale: 3 }); // a Blob
const csv = chart.toCSV();
```

Without a page, `renderToSVG(spec, { width, height })` draws the same picture in any JavaScript runtime.
