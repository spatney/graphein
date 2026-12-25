import { describe, expect, it } from 'vitest';
import { translateSpec, type Translation } from './index';

/** Input, the whole expected spec, and what is reported as lost. */
type Case = [name: string, input: object, expected: object, dropped?: string[]];

const chartjs: Case[] = [
  ['one dataset as a column of its own', {
    type: 'bar', data: { labels: ['Red', 'Blue'], datasets: [{ label: 'Votes', data: [12, 19], backgroundColor: 'rgba(54, 162, 235, 0.5)' }] }, options: { plugins: { title: { display: true, text: 'Poll' } }, scales: { y: { beginAtZero: true } } },
  }, {
    type: 'bar', title: 'Poll', data: [{ label: 'Red', Votes: 12 }, { label: 'Blue', Votes: 19 }], encoding: { x: { field: 'label' }, y: { field: 'Votes' } }, palette: ['#36a2eb'],
  }],
  ['several as rows with a series, stacked on their side', {
    type: 'bar', data: { labels: ['Q1', 'Q2'], datasets: [{ label: 'Online', data: [3, 4] }, { label: 'Retail', data: [2, 1] }] },
    options: { indexAxis: 'y', plugins: { legend: { position: 'right' } }, scales: { x: { stacked: true, title: { display: true, text: 'Revenue' }, ticks: { callback: (value: number) => `$${value}k` } }, y: { stacked: true } } },
  }, {
    type: 'bar', data: [{ label: 'Q1', series: 'Online', value: 3 }, { label: 'Q2', series: 'Online', value: 4 }, { label: 'Q1', series: 'Retail', value: 2 }, { label: 'Q2', series: 'Retail', value: 1 }],
    encoding: { x: { field: 'label' }, y: { field: 'value', title: 'Revenue', format: '$, k' }, series: { field: 'series' } }, orientation: 'horizontal', stack: true, legend: { position: 'right' },
  }],
  ['bars and a line with axes of their own', {
    type: 'bar', data: { labels: ['Jan', 'Feb'], datasets: [{ type: 'line', label: 'Margin', data: [0.3, 0.4], yAxisID: 'y1', tension: 0.3 }, { type: 'bar', label: 'Revenue', data: [100, 120] }] },
    options: { scales: { y: { max: 200 }, y1: { position: 'right', ticks: { format: { style: 'percent' } } } } },
  }, {
    type: 'combo', data: [{ label: 'Jan', Revenue: 100, Margin: 0.3 }, { label: 'Feb', Revenue: 120, Margin: 0.4 }], encoding: { x: { field: 'label' } },
    layers: [{ mark: 'bar', encoding: { y: { field: 'Revenue', scale: { domain: [0, 200] } } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'Margin', format: '.0%' } }, curve: 'monotone' }],
  }],
  ['points on a time axis, filled below', {
    type: 'line', data: { datasets: [{ label: 'Load', data: [{ x: '2024-01-01', y: 5 }, { x: '2024-01-09', y: 7 }], fill: true, stepped: true }] }, options: { scales: { x: { type: 'time' }, y: { type: 'logarithmic' } } },
  }, {
    type: 'area', data: [{ date: '2024-01-01', Load: 5 }, { date: '2024-01-09', Load: 7 }], encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'Load', scale: { type: 'log' } } }, curve: 'stepBefore',
  }],
  ['ranges and colors that only decorate', {
    type: 'bar', data: { labels: ['A', 'B', 'C'], datasets: [{ label: 'Span', data: [[1, 4], [2, 6], [3, 5]], backgroundColor: ['red', 'green', 'blue'] }] },
  }, {
    type: 'bar', data: [{ label: 'A', low: 1, high: 4 }, { label: 'B', low: 2, high: 6 }, { label: 'C', low: 3, high: 5 }], encoding: { x: { field: 'label' }, y: { field: 'low' }, y2: { field: 'high' } },
  }, ['data.datasets[0].backgroundColor']],
  ['a doughnut', {
    type: 'doughnut', data: { labels: ['A', 'B'], datasets: [{ data: [1, 3], backgroundColor: ['#111111', '#222222'] }] }, options: { cutout: '70%', plugins: { legend: { display: false } } },
  }, { type: 'pie', data: [{ label: 'A', value: 1 }, { label: 'B', value: 3 }], encoding: { theta: { field: 'value' }, color: { field: 'label' } }, palette: ['#111111', '#222222'], donut: 0.7, legend: false }],
];

const plotly: Case[] = [
  ['traces side by side', {
    data: [{ type: 'bar', x: ['a', 'b'], y: [1, 2], name: 'One' }, { type: 'bar', x: ['a', 'b'], y: [3, 4], name: 'Two' }],
    layout: { title: { text: 'Zoo<br><sub>Animals &amp; more</sub>' }, xaxis: { title: 'Kind' }, yaxis: { title: { text: 'Count (n)' }, tickprefix: '$' }, legend: { orientation: 'h', y: -0.2, title: { text: 'City' } } },
  }, {
    type: 'bar', title: { text: 'Zoo', subtitle: 'Animals & more' }, data: [{ Kind: 'a', City: 'One', Count: 1 }, { Kind: 'b', City: 'One', Count: 2 }, { Kind: 'a', City: 'Two', Count: 3 }, { Kind: 'b', City: 'Two', Count: 4 }],
    encoding: { x: { field: 'Kind', title: 'Kind' }, y: { field: 'Count', title: 'Count (n)', format: '$,' }, series: { field: 'City' } }, legend: { position: 'bottom', title: 'City' },
  }],
  ['bars on their side, which start at the bottom there', {
    data: [{ type: 'bar', orientation: 'h', x: [1, 2, 3], y: ['low', 'mid', 'high'], text: ['1', '2', '3'] }], layout: { barmode: 'stack' },
  }, {
    type: 'bar', data: [{ category: 'high', value: 3 }, { category: 'mid', value: 2 }, { category: 'low', value: 1 }], encoding: { x: { field: 'category' }, y: { field: 'value' } }, orientation: 'horizontal', labels: true,
  }],
  ['a line inside its confidence band', {
    data: [
      { x: ['2024-01-01T00:00:00', '2024-02-01T00:00:00'], y: [3, 5], mode: 'lines', line: { width: 0 }, showlegend: false },
      { x: ['2024-01-01T00:00:00', '2024-02-01T00:00:00'], y: [1, 2], mode: 'lines', line: { width: 0 }, fill: 'tonexty', showlegend: false },
      { x: ['2024-01-01T00:00:00', '2024-02-01T00:00:00'], y: [2, 4], mode: 'lines', name: 'Mean' },
    ],
  }, {
    type: 'line', data: [{ date: '2024-01-01', Mean: 2, lower: 1, upper: 3 }, { date: '2024-02-01', Mean: 4, lower: 2, upper: 5 }], encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'Mean' }, yMin: { field: 'lower' }, yMax: { field: 'upper' } },
  }],
  ['named bubbles on a log axis, from the bytes Python writes', {
    data: [{ type: 'scatter', mode: 'markers', x: { dtype: 'f8', bdata: 'AAAAAAAA8D8AAAAAAAAkQA==' }, y: [70, 80], text: ['Peru', 'Norway'], marker: { size: [5, 9], color: '#636efa' } }], layout: { xaxis: { type: 'log', range: [0, 2] } },
  }, {
    type: 'scatter', data: [{ x: 1, y: 70, size: 5, name: 'Peru' }, { x: 10, y: 80, size: 9, name: 'Norway' }],
    encoding: { x: { field: 'x', scale: { type: 'log', domain: [1, 100] } }, y: { field: 'y' }, size: { field: 'size' }, label: { field: 'name' } },
  }],
  ['a matrix whose first row is at the bottom', {
    data: [{ type: 'heatmap', z: [[1, 2], [3, 4]], x: ['a', 'b'], y: ['first', 'second'], colorscale: 'RdBu', zmin: -5, zmax: 5, zmid: 0, colorbar: { title: 'Change' } }],
  }, {
    type: 'heatmap', data: [{ x: 'a', y: 'second', Change: 3 }, { x: 'b', y: 'second', Change: 4 }, { x: 'a', y: 'first', Change: 1 }, { x: 'b', y: 'first', Change: 2 }],
    encoding: { x: { field: 'x' }, y: { field: 'y' }, color: { field: 'Change', scale: { domain: [-5, 5] } } }, scheme: 'bluered', midpoint: 0, legend: { title: 'Change' },
  }],
  ['a tree of parents, whose values are sums already', {
    data: [{ type: 'treemap', labels: ['All', 'EU', 'FR', 'IT', 'US'], parents: ['', 'All', 'EU', 'EU', 'All'], values: [9, 5, 3, 2, 4], branchvalues: 'total' }],
  }, {
    type: 'treemap', data: [{ group: 'EU', category: 'FR', value: 3 }, { group: 'EU', category: 'IT', value: 2 }, { group: 'US', category: 'US', value: 4 }], encoding: { category: { field: 'category' }, value: { field: 'value' }, group: { field: 'group' } },
  }],
  ['steps with a total at the end', {
    data: [{ type: 'waterfall', measure: ['absolute', 'relative', 'total'], x: ['Start', 'Sales', 'End'], y: [10, -4, null] }], layout: { yaxis: { ticksuffix: ' €' } },
  }, {
    type: 'waterfall', data: [{ stage: 'Start', value: 10 }, { stage: 'Sales', value: -4 }], encoding: { stage: { field: 'stage' }, value: { field: 'value', format: ', €' } }, showTotal: true, totalLabel: 'End',
  }],
  ['a dial', {
    data: [{ type: 'indicator', mode: 'gauge+number', value: 62, title: { text: 'Load' }, number: { suffix: '%' }, gauge: { axis: { range: [0, 80] }, threshold: { value: 70 }, steps: [{ range: [0, 50], color: '#00aa00' }, { range: [50, 80], color: '#aa0000' }] } }],
  }, { type: 'gauge', value: 62, label: 'Load', format: ',~f%', max: 80, target: 70, bands: [{ to: 50, color: '#00aa00' }, { to: 80, color: '#aa0000' }] }],
  ['subplots with their headings, a rule and its label', {
    data: [{ type: 'scatter', mode: 'lines', x: [1, 2], y: [3, 4] }, { type: 'pie', labels: ['a', 'b'], values: [1, 2], domain: { x: [0.55, 1], y: [0, 1] }, name: 'Share' }],
    layout: {
      xaxis: { domain: [0, 0.45] }, shapes: [{ type: 'line', xref: 'x domain', x0: 0, x1: 1, y0: 3.5, y1: 3.5, line: { color: 'red' } }],
      annotations: [{ text: 'Trend', x: 0.225, y: 1, xref: 'paper', yref: 'paper', showarrow: false }, { text: 'Limit', x: 1, xref: 'x domain', y: 3.5, yref: 'y', showarrow: false }],
    },
  }, {
    type: 'dashboard', interactions: 'none', views: [
      { id: 'trend', title: 'Trend', w: 6, h: 4, spec: { type: 'line', data: [{ x: 1, y: 3 }, { x: 2, y: 4 }], encoding: { x: { field: 'x' }, y: { field: 'y' } }, annotations: [{ value: 3.5, label: 'Limit', color: 'red' }] } },
      { id: 'share', title: 'Share', w: 6, h: 4, spec: { type: 'pie', data: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }], encoding: { theta: { field: 'value' }, color: { field: 'label' } }, sort: 'descending' } },
    ],
  }],
];

const echarts: Case[] = [
  ['a category axis with stacked areas', {
    title: { text: 'Visits', subtext: 'This week' }, legend: { bottom: 0 }, xAxis: { type: 'category', data: ['Mon', 'Tue'] }, yAxis: { type: 'value', name: 'Visits (k)', axisLabel: { formatter: '{value} k' } },
    series: [{ name: 'Web', type: 'line', stack: 'all', areaStyle: {}, smooth: true, data: [1, 2] }, { name: 'App', type: 'line', stack: 'all', areaStyle: {}, data: [3, '-'] }],
  }, {
    type: 'area', title: { text: 'Visits', subtitle: 'This week' }, data: [{ category: 'Mon', series: 'Web', Visits: 1 }, { category: 'Tue', series: 'Web', Visits: 2 }, { category: 'Mon', series: 'App', Visits: 3 }, { category: 'Tue', series: 'App', Visits: null }],
    encoding: { x: { field: 'category' }, y: { field: 'Visits', title: 'Visits (k)', format: ', k' }, series: { field: 'series' } }, stack: true, curve: 'monotone', legend: { position: 'bottom' },
  }],
  ['bars on their side from a dataset, last one on top', {
    dataset: { source: [['product', 'amount'], ['Tea', 3], ['Milk', 5]] }, xAxis: {}, yAxis: { type: 'category' }, series: [{ type: 'bar', encode: { x: 'amount', y: 'product' } }],
  }, { type: 'bar', data: [{ product: 'Milk', amount: 5 }, { product: 'Tea', amount: 3 }], encoding: { x: { field: 'product' }, y: { field: 'amount' } }, orientation: 'horizontal' }],
  ['two value axes, marks and a zoom', {
    xAxis: { type: 'category', data: ['Jan', 'Feb'] }, yAxis: [{ type: 'value', max: 50 }, { type: 'value', name: 'Temperature' }], dataZoom: [{}],
    series: [{ name: 'Rain', type: 'bar', data: [20, 40], markLine: { data: [{ type: 'average', name: 'Mean' }] } }, { name: 'Temp', type: 'line', yAxisIndex: 1, data: [2, 4] }],
  }, {
    type: 'combo', data: [{ category: 'Jan', Rain: 20, Temp: 2 }, { category: 'Feb', Rain: 40, Temp: 4 }], encoding: { x: { field: 'category' } },
    layers: [{ mark: 'bar', encoding: { y: { field: 'Rain', scale: { domain: [0, 50] } } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'Temp' } } }], axes: { y2: { title: 'Temperature' } }, annotations: [{ value: 30, label: 'Mean' }],
  }],
  ['a ring with names and shares', {
    series: [{ type: 'pie', name: 'Share', radius: ['40%', '80%'], label: { formatter: '{b}: {d}%' }, data: [{ name: 'A', value: 1 }, { name: 'B', value: 3 }] }],
  }, { type: 'pie', data: [{ label: 'A', Share: 1 }, { label: 'B', Share: 3 }], encoding: { theta: { field: 'Share' }, color: { field: 'label' } }, donut: 0.5, labels: { content: 'category-percent' } }],
  ['spokes with limits of their own, as shares of them', {
    radar: { indicator: [{ name: 'Speed', max: 10 }, { name: 'Range', max: 400 }] }, series: [{ type: 'radar', data: [{ name: 'Car', value: [5, 100] }] }],
  }, { type: 'radar', data: [{ category: 'Speed', Car: 0.5 }, { category: 'Range', Car: 0.25 }], encoding: { category: { field: 'category' }, value: { field: 'Car', format: '.0%' } }, max: 1, fill: false }],
  ['prices in the order open, close, low, high', {
    xAxis: { data: ['2024-01-02'] }, yAxis: {}, series: [{ type: 'candlestick', data: [[20, 34, 10, 38]] }],
  }, {
    type: 'candlestick', data: [{ date: '2024-01-02', open: 20, high: 38, low: 10, close: 34 }],
    encoding: { x: { field: 'date', type: 'ordinal' }, open: { field: 'open' }, high: { field: 'high' }, low: { field: 'low' }, close: { field: 'close' } },
  }],
  ['bars that an invisible series lifts', {
    xAxis: { data: ['a', 'b'] }, yAxis: {}, series: [{ type: 'bar', stack: 's', itemStyle: { color: 'transparent' }, data: [0, 5] }, { type: 'bar', name: 'Cost', stack: 's', data: [5, 2] }],
  }, { type: 'bar', data: [{ category: 'a', low: 0, high: 5 }, { category: 'b', low: 5, high: 7 }], encoding: { x: { field: 'category' }, y: { field: 'low' }, y2: { field: 'high' } } }],
];

const highcharts: Case[] = [
  ['columns stacked to 100%', {
    chart: { type: 'column' }, title: { text: 'Fruit' }, subtitle: { text: '<i>per person</i>' }, xAxis: { categories: ['John', 'Jane'] }, yAxis: { title: { text: 'Share' } }, plotOptions: { column: { stacking: 'percent', dataLabels: { enabled: true, format: '{y} kg' } } },
    series: [{ name: 'Apples', data: [1, 2] }, { name: 'Pears', data: [3, 4] }],
  }, {
    type: 'bar', title: { text: 'Fruit', subtitle: 'per person' }, data: [{ category: 'John', series: 'Apples', Share: 1 }, { category: 'Jane', series: 'Apples', Share: 2 }, { category: 'John', series: 'Pears', Share: 3 }, { category: 'Jane', series: 'Pears', Share: 4 }],
    encoding: { x: { field: 'category' }, y: { field: 'Share', title: 'Share' }, series: { field: 'series' } }, stack: 'normalize', labels: { content: 'value', format: ', kg' },
  }],
  ['labels that print shares of a stack', {
    chart: { type: 'bar' }, xAxis: { categories: ['John'] }, plotOptions: { series: { stacking: 'percent', dataLabels: { enabled: true, format: '{point.percentage:.1f}%' } } },
    series: [{ name: 'Apples', data: [1] }, { name: 'Pears', data: [3] }],
  }, {
    type: 'bar', data: [{ category: 'John', series: 'Apples', value: 1 }, { category: 'John', series: 'Pears', value: 3 }],
    encoding: { x: { field: 'category' }, y: { field: 'value' }, series: { field: 'series' } }, orientation: 'horizontal', stack: 'normalize', labels: { content: 'percent', format: '.1%' },
  }],
  ['dates counted from a start, a range around the line and a limit', {
    xAxis: { type: 'datetime' }, yAxis: { plotLines: [{ value: 6, color: 'red', label: { text: 'Limit' } }] }, tooltip: { valueSuffix: ' °C' },
    series: [{ type: 'spline', name: 'Temp', pointStart: Date.UTC(2024, 0, 1), pointInterval: 864e5, data: [3, 5] }, { type: 'arearange', linkedTo: ':previous', data: [[Date.UTC(2024, 0, 1), 1, 4], [Date.UTC(2024, 0, 2), 2, 7]] }],
  }, {
    type: 'line', data: [{ date: '2024-01-01', Temp: 3, lower: 1, upper: 4 }, { date: '2024-01-02', Temp: 5, lower: 2, upper: 7 }],
    encoding: { x: { field: 'date', type: 'temporal' }, y: { field: 'Temp', format: ', °C' }, yMin: { field: 'lower' }, yMax: { field: 'upper' } }, curve: 'monotone', annotations: [{ value: 6, label: 'Limit', color: 'red' }],
  }],
  ['bars, whose first category is on top, and an opposite axis', {
    xAxis: { categories: ['a', 'b'] }, yAxis: [{ title: { text: 'Rain' } }, { title: { text: 'Wind' }, opposite: true, labels: { format: '{value} m/s' } }], series: [{ type: 'column', name: 'Rain', data: [1, 2] }, { type: 'line', name: 'Wind', yAxis: 1, data: [3, 4] }],
  }, {
    type: 'combo', data: [{ category: 'a', Rain: 1, Wind: 3 }, { category: 'b', Rain: 2, Wind: 4 }], encoding: { x: { field: 'category' } },
    layers: [{ mark: 'bar', encoding: { y: { field: 'Rain' } } }, { mark: 'line', axis: 'right', encoding: { y: { field: 'Wind', format: ', m/s' } } }], axes: { y: { title: 'Rain' }, y2: { title: 'Wind' } },
  }],
  ['slices as pairs', {
    chart: { type: 'pie' }, plotOptions: { pie: { innerSize: '50%', dataLabels: { format: '<b>{point.name}</b>: {point.percentage:.1f} %' } } }, series: [{ name: 'Share', data: [['Chrome', 70], { name: 'Edge', y: 30 }] }], drilldown: { series: [{ id: 'Chrome', data: [1] }] },
  }, {
    type: 'pie', data: [{ label: 'Chrome', Share: 70 }, { label: 'Edge', Share: 30 }], encoding: { theta: { field: 'Share' }, color: { field: 'label' } }, donut: 0.5, labels: { content: 'category-percent' },
  }, ['drilldown']],
  ['a waterfall with a subtotal', {
    chart: { type: 'waterfall' }, xAxis: { type: 'category' }, series: [{ data: [{ name: 'Start', y: 5 }, { name: 'Balance', isIntermediateSum: true }, { name: 'Costs', y: -2 }, { name: 'End', isSum: true }] }],
  }, {
    type: 'waterfall', data: [{ stage: 'Start', value: 5 }, { stage: 'Balance', value: 5 }, { stage: 'Costs', value: -2 }, { stage: 'End', value: 3 }], encoding: { stage: { field: 'stage' }, value: { field: 'value' } }, totals: ['Balance', 'End'],
  }],
  ['bars between dates, in lanes', {
    chart: { type: 'xrange' }, xAxis: { type: 'datetime' }, yAxis: { categories: ['Build', 'Test'] }, series: [{ name: 'Plan', data: [{ x: Date.UTC(2024, 0, 1), x2: Date.UTC(2024, 0, 9), y: 0 }, { x: Date.UTC(2024, 0, 9, 12), x2: Date.UTC(2024, 0, 12), y: 1 }] }],
  }, {
    type: 'gantt', data: [{ task: 'Build', start: '2024-01-01', end: '2024-01-09' }, { task: 'Test', start: '2024-01-09T12:00', end: '2024-01-12' }], encoding: { task: { field: 'task' }, start: { field: 'start', type: 'temporal' }, end: { field: 'end', type: 'temporal' } },
  }],
];

const libraries: [Translation['from'], Case[]][] = [['Chart.js', chartjs], ['Plotly', plotly], ['ECharts', echarts], ['Highcharts', highcharts]];

describe.each(libraries)('%s specs', (from, cases) => {
  it.each(cases)('%s', (_name, input, spec, dropped = []) => {
    expect(translateSpec(input)).toEqual({ from, spec, dropped });
  });
});

it.each([
  ['a surface', { data: [{ type: 'surface', z: [[1, 2], [3, 4]] }] }],
  ['parallel axes', { parallelAxis: [{ dim: 0 }], series: [{ type: 'parallel', data: [[1, 2]] }] }],
  ['a word cloud', { chart: { type: 'wordcloud' }, series: [{ data: [['Lorem', 3]] }] }],
])('has nothing to draw for %s', (_name, input) => {
  expect(translateSpec(input)).toBeNull();
});
