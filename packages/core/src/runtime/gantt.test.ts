// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { GanttSpec } from '../spec/types';
import { resolveTheme } from '../theme';
import { validateSpec } from '../spec/validate';
import {
  buildGanttModel,
  ganttDuration,
  ganttLabelText,
  ganttScaleKind,
  ganttShortInstant,
  ganttTimeTickLabels,
  ganttValue,
} from './gantt';

const tokens = resolveTheme('light');
const size = { width: 820, height: 460 };
const DAY = 86_400_000;

const rows = [
  { task: 'Research', start: '2024-01-02', end: '2024-01-19', team: 'Product', done: 1 },
  { task: 'Design', start: '2024-01-15', end: '2024-02-09', team: 'Design', done: 0.5 },
  { task: 'Build', start: '2024-02-01', end: '2024-03-15', team: 'Engineering', done: 0.2 },
  { task: 'Launch', start: '2024-03-20', end: '2024-03-20', team: 'Product' },
];

const gantt = (over: Partial<GanttSpec> = {}): GanttSpec => ({
  type: 'gantt',
  data: rows,
  encoding: {
    task: { field: 'task' },
    start: { field: 'start' },
    end: { field: 'end' },
    group: { field: 'team' },
    progress: { field: 'done' },
  },
  ...over,
});

const build = (spec: GanttSpec, w = size.width, h = size.height) => buildGanttModel(spec, tokens, { width: w, height: h });

describe('ganttScaleKind / ganttValue', () => {
  it('reads dates as a time axis and numbers as a linear one', () => {
    expect(ganttScaleKind(gantt(), rows)).toBe('time');
    const numeric = [{ task: 'A', start: 0, end: 4 }];
    expect(ganttScaleKind(gantt({ data: numeric }), numeric)).toBe('linear');
    // A declared type wins over inference in both directions.
    expect(ganttScaleKind(gantt({ encoding: { ...gantt().encoding, start: { field: 'start', type: 'quantitative' } } }), rows)).toBe('linear');
    expect(ganttScaleKind(gantt({ data: numeric, encoding: { ...gantt().encoding, start: { field: 'start', type: 'temporal' } } }), numeric)).toBe('time');
  });

  it('parses ISO strings and Date objects as local instants, and rejects garbage', () => {
    expect(ganttValue('time', '2024-01-02')).toBe(new Date(2024, 0, 2).getTime());
    expect(ganttValue('time', new Date(2024, 0, 2))).toBe(new Date(2024, 0, 2).getTime());
    expect(ganttValue('time', 'not-a-date')).toBeNaN();
    expect(ganttValue('time', null)).toBeNaN();
    expect(ganttValue('linear', '7')).toBe(7);
    expect(ganttValue('linear', 'seven')).toBeNaN();
  });
});

describe('buildGanttModel — rows', () => {
  it('keeps every usable row in data order, with a milestone where end equals start', () => {
    const model = build(gantt());
    expect(model.kind).toBe('time');
    expect(model.tasks.map((task) => task.label)).toEqual(['Research', 'Design', 'Build', 'Launch']);
    expect(model.tasks.map((task) => task.milestone)).toEqual([false, false, false, true]);
    expect(model.tasks.map((task) => task.sourceIndex)).toEqual([0, 1, 2, 3]);
    expect(model.skipped).toBe(0);
    const launch = model.tasks[3];
    expect(launch.rect.width).toBeCloseTo(launch.rect.height);
    expect(launch.rect.x + launch.rect.width / 2).toBeCloseTo(model.xScale.map(launch.start));
  });

  it('skips and counts missing, invalid and reversed bounds without reordering or inventing anything', () => {
    const model = build(gantt({
      data: [
        { task: 'A', start: '2024-01-01', end: '2024-01-05' },
        { task: 'B', start: null, end: '2024-01-05' },
        { task: 'C', start: '2024-01-01', end: 'not-a-date' },
        { task: 'D', start: '2024-02-01', end: '2024-01-01' },
        { note: 'unrelated row' },
        { task: 'E', start: '2024-01-03', end: '2024-01-04' },
      ],
    }));
    expect(model.tasks.map((task) => task.label)).toEqual(['A', 'E']);
    expect(model.skipped).toBe(4);
    // No lane is invented for a task that has no drawable row.
    expect(model.lanes.map((lane) => lane.label)).toEqual(['A', 'E']);
  });

  it('formats Date tasks and groups through their channel format', () => {
    const at = (m: number) => new Date(2024, m, 1);
    const model = build(gantt({
      data: [{ task: at(0), start: '2024-01-01', end: '2024-01-05', team: at(3) }],
      encoding: { ...gantt().encoding, task: { field: 'task', format: '%b %Y' }, group: { field: 'team', format: '%B' } },
    }));
    expect(model.tasks.map((task) => [task.label, task.groupLabel])).toEqual([['Jan 2024', 'April']]);
  });

  it('clamps progress to 0..1 and ignores unusable progress values', () => {
    const model = build(gantt({
      data: [
        { task: 'A', start: '2024-01-01', end: '2024-01-05', done: 1.4 },
        { task: 'B', start: '2024-01-01', end: '2024-01-05', done: -0.2 },
        { task: 'C', start: '2024-01-01', end: '2024-01-05', done: 'half' },
        { task: 'D', start: '2024-01-01', end: '2024-01-05' },
      ],
    }));
    expect(model.tasks.map((task) => task.progress)).toEqual([1, 0, undefined, undefined]);
  });

  it('gives very short tasks a visible sliver that stays inside the plot', () => {
    const model = build(gantt({
      data: [
        { task: 'Year', start: '2024-01-01', end: '2024-12-31' },
        { task: 'Blip', start: '2024-12-31', end: '2024-12-31T00:05:00' },
      ],
    }));
    const blip = model.tasks[1];
    expect(blip.milestone).toBe(false);
    expect(blip.rect.width).toBeGreaterThanOrEqual(3);
    expect(blip.rect.x + blip.rect.width).toBeLessThanOrEqual(model.plot.x + model.plot.width + 1e-6);
  });
});

describe('buildGanttModel — lanes', () => {
  const repeated = [
    { task: 'QA', start: '2024-03-01', end: '2024-03-10' },
    { task: 'Dev', start: '2024-01-01', end: '2024-02-20' },
    { task: 'Ops', start: '2024-02-01', end: '2024-02-05' },
    { task: 'QA', start: '2024-01-10', end: '2024-01-12' },
  ];

  it('gives repeated tasks one shared lane drawing several bars', () => {
    const model = build(gantt({ data: repeated }));
    expect(model.lanes.map((lane) => lane.label)).toEqual(['QA', 'Dev', 'Ops']);
    expect(model.lanes[0].tasks).toHaveLength(2);
    const [a, b] = model.lanes[0].tasks;
    expect(a.rect.y).toBe(b.rect.y);
    expect(model.base.yTicks.map((tick) => tick.label)).toEqual(['QA', 'Dev', 'Ops']);
  });

  it('orders lanes by first appearance, earliest start, earliest end or total duration', () => {
    const order = (sort: GanttSpec['sort']) => build(gantt({ data: repeated, sort })).lanes.map((lane) => lane.label);
    expect(order('data')).toEqual(['QA', 'Dev', 'Ops']);
    expect(order('start')).toEqual(['Dev', 'QA', 'Ops']);
    expect(order('end')).toEqual(['QA', 'Ops', 'Dev']);
    expect(order('duration')).toEqual(['Dev', 'QA', 'Ops']);
  });

  it('keeps first-seen order for ties', () => {
    const tied = [
      { task: 'B', start: '2024-01-01', end: '2024-01-05' },
      { task: 'A', start: '2024-01-01', end: '2024-01-05' },
    ];
    expect(build(gantt({ data: tied, sort: 'start' })).lanes.map((lane) => lane.label)).toEqual(['B', 'A']);
  });

  it('stacks lanes top to bottom with bars centered and capped in height', () => {
    const model = build(gantt());
    const centers = model.lanes.map((lane) => lane.center);
    expect(centers).toEqual([...centers].sort((a, b) => a - b));
    for (const task of model.tasks.filter((t) => !t.milestone)) {
      expect(task.rect.y + task.rect.height / 2).toBeCloseTo(model.lanes[task.lane].center);
      expect(task.rect.height).toBeLessThanOrEqual(26);
    }
    expect(model.base.y.pixel('Build')).toBeCloseTo(model.lanes[2].center);
    expect(model.base.y.pixel('Nope')).toBeNaN();
  });
});

describe('buildGanttModel — axis', () => {
  it('builds a vertical time axis whose ticks sit inside the plot, with lane gridlines off', () => {
    const model = build(gantt());
    const { base, plot } = model;
    expect(base.orientation).toBe('vertical');
    expect(base.x.kind).toBe('time');
    expect(base.spec.axes?.y?.grid).toBe(false);
    expect(base.xTicks.length).toBeGreaterThan(1);
    for (const tick of base.xTicks) {
      expect(tick.pos).toBeGreaterThanOrEqual(plot.x - 0.5);
      expect(tick.pos).toBeLessThanOrEqual(plot.x + plot.width + 0.5);
    }
    const research = model.tasks[0];
    expect(base.x.pixel('2024-01-02')).toBeCloseTo(research.rect.x);
    expect(base.x.pixel('garbage')).toBeUndefined();
  });

  it('uses a linear axis of abstract units for numeric bounds', () => {
    const model = build(gantt({
      data: [
        { task: 'Lint', start: 0, end: 2.5 },
        { task: 'Test', start: 2.5, end: 9 },
      ],
    }));
    expect(model.kind).toBe('linear');
    expect(model.base.x.kind).toBe('linear');
    expect(model.base.xTicks.map((tick) => tick.label)).toContain('5');
    expect(model.tasks[1].rect.x).toBeCloseTo(model.xScale.map(2.5));
  });

  it('widens a single instant into a readable window', () => {
    const model = build(gantt({ data: [{ task: 'Go-live', start: '2024-05-01', end: '2024-05-01' }] }));
    expect(model.domain[1] - model.domain[0]).toBeGreaterThanOrEqual(2 * DAY - 1);
    const go = model.tasks[0];
    expect(go.rect.x).toBeGreaterThan(model.plot.x);
    expect(go.rect.x + go.rect.width).toBeLessThan(model.plot.x + model.plot.width);
  });

  it('keeps an annotated deadline after the plan in view', () => {
    const model = build(gantt({ annotations: [{ type: 'line', axis: 'x', value: '2024-05-01', label: 'Deadline' }] }));
    const px = model.base.x.pixel('2024-05-01')!;
    expect(px).toBeGreaterThan(model.plot.x);
    expect(px).toBeLessThanOrEqual(model.plot.x + model.plot.width);
  });

  it('honors an explicit start/end scale domain', () => {
    const model = build(gantt({ encoding: { ...gantt().encoding, start: { field: 'start', scale: { domain: ['2024-01-01', '2024-02-01'] as unknown as string[] } } } }));
    expect(model.domain).toEqual([new Date(2024, 0, 1).getTime(), new Date(2024, 1, 1).getTime()]);
  });

  it('parses explicit tickValues like the data, falling back to automatic ticks when none are usable', () => {
    const model = build(gantt({ axes: { x: { tickValues: ['2024-03-01', '2024-02-01'] as unknown as number[] } } }));
    expect(model.base.xTicks.map((tick) => tick.pos)).toEqual([model.base.x.pixel('2024-02-01'), model.base.x.pixel('2024-03-01')]);
    const epoch = build(gantt({ axes: { x: { tickValues: [new Date(2024, 1, 1).getTime()] } } }));
    expect(epoch.base.xTicks.map((tick) => tick.pos)).toEqual([epoch.base.x.pixel('2024-02-01')]);
    const unusable = build(gantt({ axes: { x: { tickValues: ['soon', null] as unknown as number[] } } }));
    expect(unusable.base.xTicks.length).toBeGreaterThan(1);
  });

  it('reserves a strip for labelled time rules so lanes start below their labels', () => {
    const plain = build(gantt());
    const labelled = build(gantt({ annotations: [{ type: 'line', axis: 'x', value: '2024-02-15', label: 'Today' }] }));
    expect(labelled.lanes[0].top).toBeGreaterThan(labelled.plot.y + 10);
    expect(plain.lanes[0].top).toBeCloseTo(plain.plot.y);
    expect(labelled.lanes[labelled.lanes.length - 1].top + labelled.laneHeight).toBeCloseTo(labelled.plot.y + labelled.plot.height);
  });
});

describe('buildGanttModel — color', () => {
  it('colors bars by group from the palette in first-seen order, with a legend', () => {
    const model = build(gantt());
    expect(model.groups.map((group) => group.label)).toEqual(['Product', 'Design', 'Engineering']);
    const [product, design] = model.groups.map((group) => group.color);
    expect(model.tasks[0].color).toBe(product);
    expect(model.tasks[1].color).toBe(design);
    expect(model.tasks[3].color).toBe(product);
    expect(model.frame.legendItems?.map((item) => item.label)).toEqual(['Product', 'Design', 'Engineering']);
    expect(model.base.series.map((series) => series.label)).toEqual(['Product', 'Design', 'Engineering']);
  });

  it('uses the accent (or an explicit palette) without a group, and ink for milestones', () => {
    const ungrouped = gantt({ encoding: { task: { field: 'task' }, start: { field: 'start' }, end: { field: 'end' } } });
    const model = build(ungrouped);
    expect(model.tasks[0].color).toBe(tokens.color.accent);
    expect(model.tasks[3].color).toBe(tokens.color.text);
    expect(model.frame.legendItems).toBeUndefined();
    expect(build({ ...ungrouped, palette: ['#7c3aed'] }).tasks[0].color).toBe('#7c3aed');
  });

  it('keeps group colors stable when a filter removes rows', () => {
    const all = build(gantt());
    const filtered = buildGanttModel(gantt({ data: rows.slice(1) }), tokens, { ...size, colorSource: rows });
    expect(filtered.tasks[0].color).toBe(all.tasks[1].color);
  });

  it('hides the legend for a single group or legend:false', () => {
    expect(build(gantt({ data: rows.slice(0, 1) })).frame.legendItems).toBeUndefined();
    expect(build(gantt({ legend: false })).frame.legendItems).toBeUndefined();
  });
});

describe('gantt formatting', () => {
  it('formats durations compactly and in full', () => {
    const model = build(gantt());
    const at = (start: number, ms: number) => ganttDuration(model, { start, end: start + ms });
    const t0 = new Date(2024, 0, 1).getTime();
    expect(at(t0, 17 * DAY)).toEqual({ short: '17d', long: '17 days' });
    expect(at(t0, DAY)).toEqual({ short: '1d', long: '1 day' });
    expect(at(t0, 6 * 3_600_000)).toEqual({ short: '6h', long: '6 hours' });
    expect(at(t0, 45 * 60_000)).toEqual({ short: '45m', long: '45 min' });
    expect(at(t0, 1.5 * 365.25 * DAY)).toEqual({ short: '1.5y', long: '1.5 years' });
    // Whole calendar days across a daylight-saving shift stay whole.
    expect(at(t0, 14 * DAY - 3_600_000).short).toBe('14d');
    const linear = build(gantt({ data: [{ task: 'A', start: 1, end: 3.5 }] }));
    expect(ganttDuration(linear, { start: 1, end: 3.5 }).short).toBe('2.5');
  });

  it('counts a one-day task across a spring-forward shift as one day, not 23 hours', (ctx) => {
    const previous = process.env.TZ;
    process.env.TZ = 'America/Los_Angeles';
    try {
      const start = new Date(2025, 2, 9).getTime();
      const end = new Date(2025, 2, 10).getTime();
      // Only meaningful where the runtime honors the zone change (it loses an hour that day).
      if (end - start !== 23 * 3_600_000) ctx.skip();
      const model = build(gantt());
      expect(ganttDuration(model, { start, end })).toEqual({ short: '1d', long: '1 day' });
      // A genuinely sub-day span that day still reads in hours.
      expect(ganttDuration(model, { start, end: start + 6 * 3_600_000 }).short).toBe('6h');
    } finally {
      if (previous === undefined) delete process.env.TZ;
      else process.env.TZ = previous;
    }
  });

  it('labels time ticks at the scale of their step', () => {
    const months = [new Date(2024, 10, 1), new Date(2024, 11, 1), new Date(2025, 0, 1)].map((d) => d.getTime());
    expect(ganttTimeTickLabels(months)).toEqual(['Nov 2024', 'Dec', 'Jan 2025']);
    const weeks = [new Date(2024, 0, 7), new Date(2024, 0, 14)].map((d) => d.getTime());
    expect(ganttTimeTickLabels(weeks)).toEqual(['Jan 7', 'Jan 14']);
    const hours = [new Date(2024, 0, 1, 21), new Date(2024, 0, 2, 0), new Date(2024, 0, 2, 3)].map((d) => d.getTime());
    expect(ganttTimeTickLabels(hours)).toEqual(['Jan 1 21:00', 'Jan 2', '03:00']);
    expect(ganttTimeTickLabels([new Date(2023, 0, 1).getTime(), new Date(2024, 0, 1).getTime()])).toEqual(['2023', '2024']);
    expect(ganttTimeTickLabels(months, '%m/%Y')).toEqual(['11/2024', '12/2024', '01/2025']);
  });

  it('labels bars with their detail beside the task axis, and with their name without one', () => {
    const model = build(gantt());
    expect(model.tasks.map((task) => ganttLabelText(model, task))).toEqual(['100%', '50%', '20%', 'Mar 20']);
    const bare = build(gantt({ encoding: { task: { field: 'task' }, start: { field: 'start' }, end: { field: 'end' } } }));
    expect(ganttLabelText(bare, bare.tasks[0])).toBe('17d');
    const named = build(gantt({ axes: { y: { show: false } } }));
    expect(named.laneAxis).toBe(false);
    expect(named.tasks.map((task) => ganttLabelText(named, task))).toEqual(['Research', 'Design', 'Build', 'Launch']);
  });

  it('dates milestones at the precision of the plan', () => {
    const hours = build(gantt({
      data: [
        { task: 'Deploy', start: '2024-01-01T21:00:00', end: '2024-01-01T23:00:00' },
        { task: 'Cutover', start: '2024-01-02T01:30:00', end: '2024-01-02T01:30:00' },
      ],
    }));
    expect(ganttShortInstant(hours, hours.tasks[1].start)).toBe('01:30');
    const longer = build(gantt({
      data: [
        { task: 'Plan', start: '2024-11-04', end: '2025-02-28' },
        { task: 'Go', start: '2025-01-15', end: '2025-01-15' },
      ],
    }));
    expect(ganttShortInstant(longer, longer.tasks[1].start)).toBe('Jan 15, 2025');
  });

  it('places lane annotations on task lanes', () => {
    const model = build(gantt({ annotations: [{ type: 'band', axis: 'y', from: 'Design', to: 'Build', label: 'Critical path' }] }));
    expect(validateSpec(model.spec).valid).toBe(true);
    expect(model.base.y.pixel('Design')).toBeCloseTo(model.lanes[1].center);
    expect((model.base.spec as { annotations?: unknown[] }).annotations).toHaveLength(1);
  });
});

describe('gantt validation', () => {
  it('accepts the documented options and rejects bad ones', () => {
    expect(validateSpec(gantt({ sort: 'duration', labels: false, cornerRadius: 6 })).valid).toBe(true);
    const errors = (spec: GanttSpec) => validateSpec(spec).errors.map((error) => error.path);
    expect(errors(gantt({ sort: 'longest' as never }))).toContain('sort');
    expect(errors(gantt({ labels: 'yes' as never }))).toContain('labels');
    expect(errors(gantt({ cornerRadius: -1 }))).toContain('cornerRadius');
    expect(errors({ ...gantt(), encoding: { task: { field: 'task' } } } as unknown as GanttSpec)).toEqual(
      expect.arrayContaining(['encoding.start', 'encoding.end']),
    );
  });
});
