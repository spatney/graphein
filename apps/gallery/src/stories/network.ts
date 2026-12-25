/** What is connected to what. */
import type { ChartSpec } from 'graphein';
import { rng } from '../content/data';
import { select, toggle } from './controls';
import type { Story, StoryArgs } from './types';

/** The services of a shop, by the team that owns them. */
const SERVICES: Record<string, string[]> = {
  Storefront: ['Website', 'Mobile app', 'Gateway', 'Search'],
  Catalog: ['Catalog', 'Pricing', 'Reviews'],
  Orders: ['Cart', 'Checkout', 'Inventory', 'Shipping'],
  Payments: ['Payments', 'Fraud checks', 'Ledger'],
  Accounts: ['Accounts', 'Notifications'],
};

/** Thousand calls per minute from one service to another. */
const CALLS: [caller: string, service: string, calls: number][] = [
  ['Website', 'Gateway', 46],
  ['Mobile app', 'Gateway', 72],
  ['Gateway', 'Search', 38],
  ['Gateway', 'Catalog', 41],
  ['Gateway', 'Accounts', 24],
  ['Gateway', 'Cart', 27],
  ['Search', 'Catalog', 30],
  ['Catalog', 'Pricing', 33],
  ['Catalog', 'Reviews', 14],
  ['Reviews', 'Accounts', 5],
  ['Cart', 'Pricing', 19],
  ['Cart', 'Inventory', 12],
  ['Cart', 'Checkout', 9],
  ['Checkout', 'Accounts', 8],
  ['Checkout', 'Inventory', 9],
  ['Checkout', 'Payments', 9],
  ['Payments', 'Fraud checks', 9],
  ['Payments', 'Ledger', 8],
  ['Payments', 'Checkout', 6],
  ['Fraud checks', 'Accounts', 7],
  ['Inventory', 'Shipping', 7],
  ['Shipping', 'Notifications', 7],
  ['Payments', 'Notifications', 8],
  ['Accounts', 'Notifications', 3],
];

/** One row per call, and one per service that says whose it is. */
function serviceCalls() {
  const owners = Object.entries(SERVICES).flatMap(([team, services]) => services.map((service) => ({ caller: service, team })));
  return [...owners, ...CALLS.map(([caller, service, calls]) => ({ caller, service, calls }))];
}

const TEAMS: Record<string, string[]> = {
  Platform: ['Amara', 'Bruno', 'Chen', 'Dara', 'Elif', 'Farid', 'Greta'],
  Mobile: ['Hugo', 'Ines', 'Jonas', 'Kavya', 'Leo', 'Mina'],
  Billing: ['Noor', 'Oskar', 'Priya', 'Quentin', 'Rosa', 'Sven', 'Tomoko'],
  Research: ['Uma', 'Viktor', 'Wanda', 'Ximena', 'Yusuf', 'Zoe'],
};

/** Everyone and their team, then how often two of them reviewed each other's code: often inside a team, now and then across. */
function reviews() {
  const r = rng(52);
  const people = Object.entries(TEAMS).flatMap(([team, names]) => names.map((author) => ({ author, team })));
  const pairs = people.flatMap((a, i) =>
    people.slice(i + 1).flatMap((b) => {
      const together = a.team === b.team;
      const met = r() < (together ? 0.62 : 0.035);
      return met ? [{ author: a.author, reviewer: b.author, reviews: 1 + Math.floor(r() * (together ? 9 : 3)) }] : [];
    }),
  );
  return [...people, ...pairs];
}

export const networkStories: Story[] = [
  {
    id: 'network-code-reviews',
    type: 'network',
    group: 'Network',
    title: 'Groups that form by themselves',
    blurb: 'A line for every two people who reviewed each other’s code. Nothing says where a team goes; its reviews pull it together.',
    asks: ['relationship'],
    tags: ['graph', 'nodes', 'links', 'clusters', 'force', 'people'],
    controls: [select('nodeSize', 'Circle area', [['degree', 'Number of links'], ['value', 'Reviews in total'], ['fixed', 'All the same']])],
    spec: (a: StoryArgs = {}) =>
      ({
        type: 'network',
        data: reviews(),
        encoding: {
          source: { field: 'author' },
          target: { field: 'reviewer' },
          value: { field: 'reviews', title: 'Reviews' },
          group: { field: 'team', title: 'Team' },
        },
        nodeSize: a.nodeSize === 'degree' ? undefined : a.nodeSize,
        title: { text: 'Who reviews whose code', subtitle: 'Thicker lines are more reviews' },
      }) as ChartSpec,
  },
  {
    id: 'network-service-calls',
    type: 'network',
    group: 'Network',
    title: 'Links with a direction',
    blurb: 'Which service calls which, and how often. Unlike a sankey, it can go in circles.',
    asks: ['flow', 'relationship'],
    tags: ['graph', 'nodes', 'arrows', 'directed', 'dependencies', 'architecture'],
    size: 'wide',
    controls: [select('layout', 'Layout', [['force', 'By connection'], ['circular', 'On a ring']]), toggle('directed', 'Arrows', true)],
    spec: (a: StoryArgs = {}) =>
      ({
        type: 'network',
        data: serviceCalls(),
        encoding: {
          source: { field: 'caller' },
          target: { field: 'service' },
          value: { field: 'calls', title: 'Thousand calls a minute' },
          group: { field: 'team', title: 'Team' },
        },
        directed: a.directed !== false,
        layout: a.layout === 'circular' ? 'circular' : undefined,
        title: { text: 'Service calls', subtitle: 'Thousand calls a minute, colored by the team that owns the service' },
      }) as ChartSpec,
  },
];
