import type { ChartSpec } from 'graphein';
import type { Story, StoryArgs, StoryControl } from './types';

const story = (s: Story) => s;

const SORTS = ['data', 'start', 'end', 'duration'] as const;
const sortControl: StoryControl = {
  id: 'sort',
  kind: 'select',
  label: 'Lane order',
  options: SORTS.map((value) => ({ value })),
  default: 'data',
};
const labelsControl: StoryControl = { id: 'labels', kind: 'toggle', label: 'Bar labels', default: true };

function sortOf(args: StoryArgs): (typeof SORTS)[number] {
  const value = String(args.sort ?? 'data');
  return (SORTS as readonly string[]).includes(value) ? (value as (typeof SORTS)[number]) : 'data';
}

/** A product launch: four teams, completed shares as of "today", two milestones. */
const LAUNCH = [
  { task: 'Market research', team: 'Product', start: '2025-01-06', end: '2025-01-31', done: 1 },
  { task: 'Requirements', team: 'Product', start: '2025-01-20', end: '2025-02-14', done: 1 },
  { task: 'UX design', team: 'Design', start: '2025-02-03', end: '2025-03-14', done: 1 },
  { task: 'Design system', team: 'Design', start: '2025-02-17', end: '2025-03-28', done: 0.95 },
  { task: 'Backend API', team: 'Engineering', start: '2025-02-24', end: '2025-04-25', done: 0.65 },
  { task: 'Web app', team: 'Engineering', start: '2025-03-10', end: '2025-05-09', done: 0.4 },
  { task: 'Mobile app', team: 'Engineering', start: '2025-03-24', end: '2025-05-23', done: 0.2 },
  { task: 'Beta release', team: 'Engineering', start: '2025-05-02', end: '2025-05-02' },
  { task: 'Beta program', team: 'Product', start: '2025-05-05', end: '2025-05-30', done: 0 },
  { task: 'Launch campaign', team: 'Marketing', start: '2025-05-12', end: '2025-06-13', done: 0 },
  { task: 'Public launch', team: 'Marketing', start: '2025-06-16', end: '2025-06-16' },
];

/**
 * A quarterly release train: each workstream runs discovery → build → hardening
 * sprints (repeated tasks share a lane), ahead of a code freeze and the release.
 */
const TRAIN = [
  { stream: 'Platform', phase: 'Discovery', start: '2025-07-07', end: '2025-07-18' },
  { stream: 'Platform', phase: 'Build', start: '2025-07-21', end: '2025-08-29' },
  { stream: 'Platform', phase: 'Hardening', start: '2025-09-01', end: '2025-09-12' },
  { stream: 'Payments', phase: 'Discovery', start: '2025-07-07', end: '2025-07-25' },
  { stream: 'Payments', phase: 'Build', start: '2025-07-28', end: '2025-09-05' },
  { stream: 'Payments', phase: 'Hardening', start: '2025-09-08', end: '2025-09-19' },
  { stream: 'Search', phase: 'Discovery', start: '2025-07-14', end: '2025-07-25' },
  { stream: 'Search', phase: 'Build', start: '2025-07-28', end: '2025-08-22' },
  { stream: 'Search', phase: 'Hardening', start: '2025-08-25', end: '2025-09-12' },
  { stream: 'Mobile', phase: 'Discovery', start: '2025-07-07', end: '2025-08-01' },
  { stream: 'Mobile', phase: 'Build', start: '2025-08-04', end: '2025-09-12' },
  { stream: 'Mobile', phase: 'Hardening', start: '2025-09-15', end: '2025-09-26' },
  { stream: 'Release', phase: 'Hardening', start: '2025-09-15', end: '2025-09-26' },
  { stream: 'Release', phase: 'Release', start: '2025-09-30', end: '2025-09-30' },
];

/** One CI run on a monorepo, in minutes since the push — a numeric (linear) axis. */
const PIPELINE = [
  { job: 'Checkout', stage: 'Setup', from: 0, to: 0.6 },
  { job: 'Install deps', stage: 'Setup', from: 0.6, to: 3.1 },
  { job: 'Lint', stage: 'Verify', from: 3.1, to: 4.4 },
  { job: 'Type check', stage: 'Verify', from: 3.1, to: 5.6 },
  { job: 'Unit tests', stage: 'Verify', from: 3.1, to: 8.2 },
  { job: 'Build bundles', stage: 'Build', from: 5.6, to: 9.8 },
  { job: 'Integration tests', stage: 'Test', from: 9.8, to: 15.4 },
  { job: 'E2E · Chrome', stage: 'Test', from: 9.8, to: 17.6 },
  { job: 'E2E · Safari', stage: 'Test', from: 9.8, to: 19.3 },
  { job: 'Publish', stage: 'Release', from: 19.3, to: 20.5 },
  { job: 'Deploy', stage: 'Release', from: 20.5, to: 22.4 },
];

/** Gantt stories. */
export const ganttStories: Story[] = [
  story({
    id: 'gantt-launch-roadmap',
    group: 'Gantt',
    title: 'Gantt — Launch roadmap',
    blurb: 'Teams color the bars, the shaded share of each bar is complete, diamonds mark milestones, and a dashed rule marks today.',
    tags: ['timeline', 'roadmap', 'progress', 'milestones', 'annotations'],
    wide: true,
    height: 460,
    controls: [sortControl, labelsControl],
    spec: (args: StoryArgs = {}): ChartSpec => ({
      type: 'gantt',
      title: { text: 'Product launch roadmap', subtitle: 'H1 2025 · shaded share of each bar is complete' },
      data: LAUNCH,
      encoding: {
        task: { field: 'task' },
        start: { field: 'start', type: 'temporal' },
        end: { field: 'end', type: 'temporal' },
        group: { field: 'team', title: 'Team' },
        progress: { field: 'done', title: 'Complete' },
      },
      sort: sortOf(args),
      labels: args.labels !== false,
      annotations: [{ type: 'line', axis: 'x', value: '2025-04-07', label: 'Today', color: '#e11d48' }],
    }),
  }),
  story({
    id: 'gantt-release-train',
    group: 'Gantt',
    title: 'Gantt — Release train',
    blurb: 'Repeated tasks share a lane: every workstream runs discovery, build and hardening sprints ahead of a shaded code freeze.',
    tags: ['timeline', 'sprints', 'lanes', 'bands'],
    wide: true,
    height: 400,
    controls: [sortControl, labelsControl],
    spec: (args: StoryArgs = {}): ChartSpec => ({
      type: 'gantt',
      title: { text: 'Q3 release train', subtitle: 'Sprints by workstream · labels show each sprint’s length' },
      data: TRAIN,
      encoding: {
        task: { field: 'stream', title: 'Workstream' },
        start: { field: 'start', type: 'temporal' },
        end: { field: 'end', type: 'temporal' },
        group: { field: 'phase', title: 'Phase' },
      },
      sort: sortOf(args),
      labels: args.labels !== false,
      cornerRadius: 4,
      annotations: [{ type: 'band', axis: 'x', from: '2025-09-15', to: '2025-09-26', label: 'Code freeze', color: '#6366f1', fillOpacity: 0.1 }],
    }),
  }),
  story({
    id: 'gantt-ci-pipeline',
    group: 'Gantt',
    title: 'Gantt — CI pipeline',
    blurb: 'Numeric starts and ends use a linear axis: one CI run, in minutes since the push, with parallel jobs per stage.',
    tags: ['timeline', 'linear-axis', 'durations'],
    wide: true,
    height: 420,
    controls: [sortControl, labelsControl],
    spec: (args: StoryArgs = {}): ChartSpec => ({
      type: 'gantt',
      title: { text: 'CI run #4812', subtitle: 'Minutes since push · labels show each job’s duration' },
      data: PIPELINE,
      encoding: {
        task: { field: 'job' },
        start: { field: 'from', type: 'quantitative', title: 'Started (min)' },
        end: { field: 'to', type: 'quantitative', title: 'Finished (min)' },
        group: { field: 'stage', title: 'Stage' },
      },
      axes: { x: { title: 'Minutes since push' } },
      sort: sortOf(args),
      labels: args.labels !== false,
    }),
  }),
];
