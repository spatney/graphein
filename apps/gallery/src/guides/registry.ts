/** What the guides are called and what they cover. Their text loads when one is opened. */
export interface GuideMeta {
  id: string;
  title: string;
  summary: string;
}

export const guides: GuideMeta[] = [
  { id: 'get-started', title: 'Get started', summary: 'Install Graphein and draw a first chart in a page, in React, on a server, or from an agent.' },
  { id: 'core-concepts', title: 'Core concepts', summary: 'What goes into a spec, and what happens between the JSON and the finished chart.' },
  { id: 'data-transforms', title: 'Data and transforms', summary: 'Filter, group, bin, unpivot and derive columns inside the spec.' },
  { id: 'formatting', title: 'Formatting and styling', summary: 'Number and date formats, titles, legends and colors.' },
  { id: 'labels-ranges', title: 'Labels, ranges and uncertainty', summary: 'Values on the marks, ranges between two columns, and error bars.' },
  { id: 'annotations', title: 'Annotations and trends', summary: 'Reference lines, shaded bands, marked peaks, fitted lines and forecasts.' },
  { id: 'faceting', title: 'Small multiples', summary: 'Split one chart into a grid of panels that share their scales.' },
  { id: 'interactivity', title: 'Interactivity', summary: 'Selections as data: filters, highlights and charts that answer to each other.' },
  { id: 'exploration', title: 'Zoom, brush and stream', summary: 'Let readers look closer, link charts by range, append live rows, and export.' },
  { id: 'dashboards', title: 'Dashboards', summary: 'Many views on one grid, sharing data and selections, in a single spec.' },
  { id: 'agent-loop', title: 'The agent loop', summary: 'Validate a spec, repair it, draw it, and read what the chart reports about itself.' },
  { id: 'themes-sketch', title: 'Themes and sketch', summary: 'Light, dark and custom colors, and the hand-drawn style.' },
  { id: 'performance', title: 'Performance', summary: 'Large datasets, long tables, and drawing without a browser.' },
  { id: 'accessibility', title: 'Accessibility', summary: 'Generated descriptions, keyboard access and readable colors.' },
];

/** The tutorial, in order. Each chapter ends with a spec to change. */
export const chapters: GuideMeta[] = [
  { id: 'one-rule', title: 'The one rule', summary: 'A chart is one JSON object: a type, rows of data, and an encoding.' },
  { id: 'tidy-data', title: 'Tidy data and series', summary: 'One row per observation, and a series channel to split the groups.' },
  { id: 'encoding-channels', title: 'Encoding channels', summary: 'Show four columns in one scatter plot with x, y, color and size.' },
  { id: 'choose-a-type', title: 'Choosing a chart type', summary: 'Pick the type that matches the question.' },
  { id: 'transforms', title: 'Reshape with transforms', summary: 'Add up rows inside the spec, before they are drawn.' },
  { id: 'formatting', title: 'Format numbers and dates', summary: 'Turn raw values into dollars, percentages and months.' },
  { id: 'annotations', title: 'Annotations', summary: 'Put a target line next to the measured values.' },
  { id: 'insights-trendlines', title: 'Insights and trend lines', summary: 'Let the chart mark its own peaks and fit its own trend.' },
  { id: 'faceting', title: 'Small multiples', summary: 'Give every group a panel of its own.' },
  { id: 'validate-repair', title: 'Validate and repair', summary: 'Read what is wrong with a spec and fix it.' },
  { id: 'report-summarize', title: 'Report and summarize', summary: 'Ask a drawn chart how it turned out.' },
  { id: 'slicers', title: 'Filters', summary: 'Add a dropdown slicer, and every chart with the same column follows.' },
  { id: 'dashboards', title: 'Dashboards', summary: 'Arrange several views on one grid.' },
  { id: 'themes-sketch', title: 'Themes and sketch', summary: 'Restyle a chart from inside its spec.' },
];
