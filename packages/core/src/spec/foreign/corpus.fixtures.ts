/**
 * Specs for other chart libraries, written the way their galleries and language
 * models write them: every one has to come out as a valid spec that draws cleanly.
 */

const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
const starts = ['2024-01-01', '2024-02-01', '2024-03-01', '2024-04-01', '2024-05-01', '2024-06-01'];
const regions = ['North', 'South', 'East'];
const sales = starts.flatMap((date, i) => regions.map((region, j) => ({ date, region, sales: 40 + ((i * 17 + j * 31) % 50), cost: 20 + ((i * 7 + j * 13) % 30) })));
const cars = Array.from({ length: 40 }, (_, i) => ({ name: `Car ${i + 1}`, horsepower: 60 + ((i * 37) % 150), mpg: Math.round(45 - ((i * 37) % 150) / 5 + ((i * 11) % 9)), origin: ['USA', 'Japan', 'Europe'][i % 3] }));
const days = Array.from({ length: 24 }, (_, i) => `2024-03-${String(i + 1).padStart(2, '0')}`);
const price = days.map((_, i) => 100 + Math.round(10 * Math.sin(i / 3)));
const wave = (length: number, middle: number, reach: number): number[] => Array.from({ length }, (_, i) => Math.round((middle + reach * Math.sin(i * 0.7) + ((i * 7) % 3)) * 10) / 10);

const quantitative = (field: string, more: object = {}): object => ({ field, type: 'quantitative', ...more });
const nominal = (field: string, more: object = {}): object => ({ field, type: 'nominal', ...more });
const temporal = { field: 'date', type: 'temporal' };
const schema = 'https://vega.github.io/schema/vega-lite/v5.json';

const vegaLite = {
  'simple bars': { $schema: schema, description: 'A simple bar chart with embedded data.', data: { values: [{ a: 'A', b: 28 }, { a: 'B', b: 55 }, { a: 'C', b: 43 }] }, mark: 'bar', encoding: { x: nominal('a', { axis: { labelAngle: 0 } }), y: quantitative('b') } },
  'sorted bars': { data: { values: cars.slice(0, 8) }, mark: 'bar', encoding: { y: nominal('name', { sort: '-x' }), x: quantitative('horsepower', { title: 'Horsepower' }) }, width: 'container', height: { step: 20 } },
  'stacked bars': { data: { values: sales }, mark: 'bar', encoding: { x: { timeUnit: 'yearmonth', field: 'date', type: 'ordinal', title: 'Month' }, y: quantitative('sales', { aggregate: 'sum' }), color: nominal('region', { title: 'Region' }) } },
  'grouped bars': { data: { values: sales }, mark: 'bar', encoding: { x: nominal('region'), xOffset: { field: 'date', timeUnit: 'quarter' }, y: quantitative('sales', { aggregate: 'mean' }), color: { field: 'date', timeUnit: 'quarter' } } },
  'histogram': { data: { values: cars }, mark: 'bar', encoding: { x: quantitative('mpg', { bin: true }), y: { aggregate: 'count' }, color: nominal('origin') } },
  'multi-series line': { data: { values: sales }, mark: { type: 'line', point: true, tooltip: true }, encoding: { x: temporal, y: quantitative('sales', { scale: { zero: false } }), color: nominal('region') } },
  'scatter with a fit': { data: { values: cars }, layer: [{ mark: { type: 'point', filled: true }, encoding: { x: quantitative('horsepower'), y: quantitative('mpg') } }, { mark: { type: 'line', color: 'firebrick' }, transform: [{ regression: 'mpg', on: 'horsepower' }], encoding: { x: quantitative('horsepower'), y: quantitative('mpg') } }] },
  'heatmap with numbers': { data: { values: sales }, encoding: { x: { timeUnit: 'month', field: 'date', type: 'ordinal' }, y: nominal('region') }, layer: [{ mark: 'rect', encoding: { color: quantitative('sales') } }, { mark: 'text', encoding: { text: quantitative('sales') } }] },
  'donut': { data: { values: [{ category: 'A', value: 4 }, { category: 'B', value: 6 }, { category: 'C', value: 10 }] }, mark: { type: 'arc', innerRadius: 50 }, encoding: { theta: quantitative('value'), color: nominal('category') } },
  'dual axis': { data: { values: sales }, encoding: { x: { timeUnit: 'yearmonth', field: 'date', type: 'ordinal' } }, layer: [{ mark: { type: 'bar', opacity: 0.5 }, encoding: { y: quantitative('sales', { aggregate: 'sum' }) } }, { mark: { type: 'line', color: '#e45756' }, encoding: { y: quantitative('cost', { aggregate: 'mean' }) } }], resolve: { scale: { y: 'independent' } } },
  'linked views': { data: { values: cars }, vconcat: [{ params: [{ name: 'brush', select: { type: 'interval' } }], mark: 'point', encoding: { x: quantitative('horsepower'), y: quantitative('mpg'), color: { condition: { param: 'brush', ...nominal('origin') }, value: 'lightgray' } } }, { mark: 'bar', transform: [{ filter: { param: 'brush' } }], encoding: { y: nominal('origin'), x: { aggregate: 'count' } } }] },
  'small multiples': { data: { values: sales }, mark: 'area', encoding: { x: temporal, y: quantitative('sales'), row: nominal('region') } },
};

const chartjs = {
  'bars in many colors': { type: 'bar', data: { labels: months, datasets: [{ label: '# of Votes', data: [12, 19, 3, 5, 2, 3], backgroundColor: ['rgba(255, 99, 132, 0.2)', 'rgba(54, 162, 235, 0.2)', 'rgba(255, 206, 86, 0.2)', 'rgba(75, 192, 192, 0.2)', 'rgba(153, 102, 255, 0.2)', 'rgba(255, 159, 64, 0.2)'], borderWidth: 1 }] }, options: { scales: { y: { beginAtZero: true } } } },
  'two smooth lines': { type: 'line', data: { labels: months, datasets: [{ label: 'This year', data: [65, 59, 80, 81, 56, 55], borderColor: 'rgb(75, 192, 192)', tension: 0.4 }, { label: 'Last year', data: [28, 48, 40, 19, 86, 27], borderColor: 'rgb(255, 99, 132)', tension: 0.4 }] }, options: { responsive: true, plugins: { legend: { position: 'top' }, title: { display: true, text: 'Orders' } } } },
  'stacked, on their side': { type: 'bar', data: { labels: ['Q1', 'Q2', 'Q3'], datasets: [{ label: 'Online', data: [30, 40, 50] }, { label: 'Retail', data: [20, 25, 22] }] }, options: { indexAxis: 'y', scales: { x: { stacked: true }, y: { stacked: true } } } },
  'doughnut': { type: 'doughnut', data: { labels: ['Direct', 'Search', 'Social'], datasets: [{ data: [300, 50, 100], backgroundColor: ['rgb(255, 99, 132)', 'rgb(54, 162, 235)', 'rgb(255, 205, 86)'], hoverOffset: 4 }] } },
  'bubbles': { type: 'bubble', data: { datasets: [{ label: 'Markets', data: [{ x: 20, y: 30, r: 15 }, { x: 40, y: 10, r: 10 }, { x: 30, y: 22, r: 6 }], backgroundColor: 'rgb(255, 99, 132)' }] } },
  'radar': { type: 'radar', data: { labels: ['Speed', 'Comfort', 'Safety', 'Price'], datasets: [{ label: 'Car A', data: [65, 59, 90, 81], fill: true }, { label: 'Car B', data: [28, 48, 40, 19], fill: true }] }, options: { scales: { r: { suggestedMin: 0, suggestedMax: 100 } } } },
  'mixed': { type: 'bar', data: { labels: months, datasets: [{ label: 'Revenue', data: [120, 150, 135, 170, 180, 160], yAxisID: 'y' }, { type: 'line', label: 'Margin', data: [0.31, 0.35, 0.33, 0.38, 0.4, 0.36], yAxisID: 'y1' }] }, options: { scales: { y: { position: 'left', title: { display: true, text: 'Revenue ($k)' } }, y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { format: { style: 'percent' } } } } } },
  'version 2': { type: 'horizontalBar', data: { labels: ['Africa', 'Asia', 'Europe'], datasets: [{ label: 'Population (millions)', backgroundColor: '#3e95cd', data: [2478, 5267, 734] }] }, options: { legend: { display: false }, title: { display: true, text: 'Predicted population' }, scales: { xAxes: [{ ticks: { beginAtZero: true } }] } } },
};

const plotly = {
  'grouped bars': { data: [{ x: ['giraffes', 'orangutans', 'monkeys'], y: [20, 14, 23], name: 'SF Zoo', type: 'bar' }, { x: ['giraffes', 'orangutans', 'monkeys'], y: [12, 18, 29], name: 'LA Zoo', type: 'bar' }], layout: { barmode: 'group', title: { text: 'Animals by zoo' } } },
  'lines and markers': { data: [{ x: [1, 2, 3, 4], y: [10, 15, 13, 17], mode: 'markers', type: 'scatter', name: 'Seen' }, { x: [1, 2, 3, 4], y: [12, 9, 15, 12], mode: 'lines+markers', type: 'scatter', name: 'Expected' }], layout: { xaxis: { title: 'Week' }, yaxis: { title: 'Visits' } } },
  'filled areas': { data: [{ x: starts, y: [40, 20, 30, 40, 45, 50], stackgroup: 'one', name: 'Web' }, { x: starts, y: [50, 70, 40, 60, 62, 58], stackgroup: 'one', name: 'Mobile' }] },
  'pie': { data: [{ values: [19, 26, 55], labels: ['Residential', 'Commercial', 'Utility'], type: 'pie', hole: 0.4 }], layout: { title: 'Electricity', height: 400, width: 500 } },
  'overlaid histograms': { data: [{ x: wave(60, 40, 12), type: 'histogram', name: 'Control', opacity: 0.6 }, { x: wave(60, 50, 12), type: 'histogram', name: 'Test', opacity: 0.6 }], layout: { barmode: 'overlay' } },
  'boxes': { data: [{ y: wave(30, 20, 5), type: 'box', name: 'Control', boxpoints: 'all' }, { y: wave(30, 28, 7), type: 'box', name: 'Treatment' }], layout: { yaxis: { title: 'Score' } } },
  'candles with their volume': { data: [{ type: 'candlestick', x: days, open: price, high: price.map((one) => one + 4), low: price.map((one) => one - 3), close: price.map((one, i) => one + (i % 3) - 1) }, { type: 'bar', x: days, y: price.map((one) => one * 9), name: 'Volume', yaxis: 'y2' }], layout: { xaxis: { rangeslider: { visible: false } }, yaxis: { domain: [0.3, 1] }, yaxis2: { domain: [0, 0.2] } } },
  'flows': { data: [{ type: 'sankey', orientation: 'h', node: { pad: 15, label: ['A1', 'A2', 'B1', 'B2', 'C1'] }, link: { source: [0, 1, 0, 2, 3], target: [2, 3, 3, 4, 4], value: [8, 4, 2, 8, 4] } }], layout: { title: 'Energy' } },
  'funnel': { data: [{ type: 'funnel', y: ['Visits', 'Downloads', 'Invoices', 'Deals'], x: [39, 27.4, 11, 2], textinfo: 'value+percent initial' }] },
  'small numbers': { data: [{ type: 'indicator', mode: 'number+delta', value: 450, title: { text: 'Orders' }, delta: { reference: 400 }, domain: { row: 0, column: 0 } }, { type: 'indicator', mode: 'gauge+number', value: 62, title: { text: 'Load' }, gauge: { axis: { range: [0, 100] } }, domain: { row: 0, column: 1 } }], layout: { grid: { rows: 1, columns: 2, pattern: 'independent' } } },
};

const echarts = {
  'basic line': { xAxis: { type: 'category', data: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'] }, yAxis: { type: 'value' }, series: [{ data: [820, 932, 901, 934, 1290], type: 'line' }] },
  'bars on their side': { title: { text: 'World population' }, tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } }, legend: {}, grid: { left: '3%', containLabel: true }, xAxis: { type: 'value' }, yAxis: { type: 'category', data: ['Brazil', 'USA', 'India', 'China'] }, series: [{ name: '2011', type: 'bar', data: [18203, 29034, 104970, 131744] }, { name: '2012', type: 'bar', data: [19325, 31000, 121594, 134141] }] },
  'a dataset': { legend: {}, tooltip: {}, dataset: { source: [['product', '2015', '2016'], ['Latte', 43.3, 85.8], ['Milk Tea', 83.1, 73.4], ['Cocoa', 86.4, 65.2]] }, xAxis: { type: 'category' }, yAxis: {}, series: [{ type: 'bar' }, { type: 'bar' }] },
  'rain and temperature': { tooltip: { trigger: 'axis' }, xAxis: [{ type: 'category', data: months }], yAxis: [{ type: 'value', name: 'Rain', axisLabel: { formatter: '{value} ml' } }, { type: 'value', name: 'Temperature', axisLabel: { formatter: '{value} °C' } }], series: [{ name: 'Rain', type: 'bar', data: [2, 4.9, 7, 23.2, 25.6, 76.7] }, { name: 'Temperature', type: 'line', yAxisIndex: 1, data: [2, 2.2, 3.3, 4.5, 6.3, 10.2] }] },
  'pie': { title: { text: 'Referer', left: 'center' }, tooltip: { trigger: 'item' }, legend: { orient: 'vertical', left: 'left' }, series: [{ name: 'Access From', type: 'pie', radius: '50%', data: [{ value: 1048, name: 'Search' }, { value: 735, name: 'Direct' }, { value: 580, name: 'Email' }] }] },
  'punch card': { tooltip: { position: 'top' }, xAxis: { type: 'category', data: ['12a', '1a', '2a'] }, yAxis: { type: 'category', data: ['Saturday', 'Friday'] }, visualMap: { min: 0, max: 10, calculable: true }, series: [{ name: 'Punch Card', type: 'heatmap', data: [[0, 0, 5], [1, 0, 1], [2, 0, 4], [0, 1, 7], [1, 1, 3], [2, 1, 9]], label: { show: true } }] },
  'gauge': { series: [{ type: 'gauge', progress: { show: true }, detail: { valueAnimation: true, formatter: '{value}%' }, data: [{ value: 50, name: 'Score' }] }] },
  'rings of a tree': { series: { type: 'sunburst', data: [{ name: 'Grandpa', children: [{ name: 'Uncle', value: 15 }, { name: 'Father', value: 10 }] }, { name: 'Nancy', children: [{ name: 'Nike', value: 8 }] }] } },
};

const highcharts = {
  'columns': { chart: { type: 'column' }, title: { text: 'Corn and wheat' }, xAxis: { categories: ['USA', 'China', 'Brazil'], crosshair: true }, yAxis: { min: 0, title: { text: '1000 metric tons' } }, tooltip: { valueSuffix: ' (1000 MT)' }, series: [{ name: 'Corn', data: [406292, 260000, 107000] }, { name: 'Wheat', data: [51086, 136000, 5500] }] },
  'lines from a start': { title: { text: 'Growth' }, yAxis: { title: { text: 'Employees' } }, legend: { layout: 'vertical', align: 'right', verticalAlign: 'middle' }, plotOptions: { series: { pointStart: 2010 } }, series: [{ name: 'Installation', data: [43934, 48656, 65165, 81827] }, { name: 'Manufacturing', data: [24916, 37941, 29742, 29851] }] },
  'slices': { chart: { type: 'pie' }, title: { text: 'Browsers' }, plotOptions: { pie: { allowPointSelect: true, dataLabels: { enabled: true, format: '<b>{point.name}</b>: {point.percentage:.1f} %' } } }, series: [{ name: 'Brands', colorByPoint: true, data: [{ name: 'Chrome', y: 70.67, sliced: true }, { name: 'Edge', y: 14.77 }, { name: 'Firefox', y: 14.56 }] }] },
  'percent bars': { chart: { type: 'bar' }, xAxis: { categories: ['A', 'B'] }, plotOptions: { series: { stacking: 'percent' } }, series: [{ name: 'Yes', data: [3, 5] }, { name: 'No', data: [2, 2] }] },
  'an area over time': { chart: { zoomType: 'x' }, xAxis: { type: 'datetime' }, yAxis: { title: { text: 'Rate' } }, series: [{ type: 'area', name: 'USD to EUR', data: days.map((day, i) => [Date.parse(day), 0.7 + (i % 5) / 50]) }] },
  'error bars': { xAxis: { categories: ['Jan', 'Feb', 'Mar'] }, series: [{ name: 'Rainfall', type: 'column', data: [49.9, 71.5, 106.4] }, { name: 'Error', type: 'errorbar', data: [[48, 51], [68, 73], [92, 110]] }] },
  'a polar web': { chart: { polar: true, type: 'line' }, xAxis: { categories: ['Sales', 'Marketing', 'Support'] }, yAxis: { gridLineInterpolation: 'polygon', min: 0 }, series: [{ name: 'Allocated', data: [43000, 19000, 35000] }, { name: 'Actual', data: [50000, 39000, 31000] }] },
};

/** Specs by library and name. */
export const corpus: Record<string, Record<string, unknown>> = { 'Vega-Lite': vegaLite, 'Chart.js': chartjs, Plotly: plotly, ECharts: echarts, Highcharts: highcharts };
