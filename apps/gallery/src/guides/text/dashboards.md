A dashboard is one spec for a whole page: the data, the views on a grid, and what happens when a reader picks something.

## Views on a grid

Each view has an `id` and a `spec`, which can be any chart or filter. Views without `data` use the dashboard's.

- `w` and `h` set how many columns and rows of the grid a view takes. There are 12 columns, and fewer on small screens.
- `title`, `subtitle` and `accent` dress the card around it.
- `layout.sections` puts views under headings.
- `"interactions": "auto"` connects the page. A filter applies to every view that uses its column, and a click on a chart filters the others.

![Two filters, a figure, a trend and a table](sales-page)

Draw it with `renderDashboard('#app', spec)`, or with `<Dashboard>` in React.

## Start from a table

`recommendDashboard` reads rows and makes the page: filters for the categories and dates, a figure for each measure, the main one over time and by category, and the rows themselves.

```ts
import { parseTable, recommendDashboard } from 'graphein';

const { spec, findings } = recommendDashboard(parseTable(csv).rows);
```

`findings` says which measures it adds up and which it averages, for you to confirm. The spec is an ordinary one, to change as you like. [This page](/charts/dashboard-from-rows) was made that way. You can also paste a table into [the editor](/edit).

## Connections of your own

Replace `"auto"` with a list to decide what affects what, and whether the others are filtered or only highlighted.

```json
"interactions": [
  { "source": "region", "target": "*", "as": "filter" },
  { "source": "trend", "target": ["table"], "as": "highlight", "fields": ["month"] }
]
```
