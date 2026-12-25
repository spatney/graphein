import api from 'virtual:graphein-api';
import type { Destination } from '../shell/destinations';
import { allOptions, entries } from './entries';
import { DIAGNOSTIC_CATALOG } from 'graphein';

/** What the site's search can lead to in the reference. */
export const destinations = (): Destination[] => [
  ...entries.map(({ id, label, summary }) => ({ to: `/reference/${id}`, name: label, kind: 'Reference', text: `${id} ${summary}` })),
  ...allOptions().map(({ name, description, places: [first, ...others] }) => ({
    to: `/reference/${first.entry.id}/${first.path}`,
    name: first.path,
    kind: others.length > 0 ? `Option · ${first.entry.label} and ${others.length} more` : `Option · ${first.entry.label}`,
    text: `${name} ${description}`,
    code: true,
  })),
  ...api.functions.map(({ name, doc }) => ({ to: `/reference/functions/${name}`, name: `${name}()`, kind: 'Function', text: doc, code: true })),
  ...Object.entries(DIAGNOSTIC_CATALOG).map(([code, { summary }]) => ({ to: `/reference/report/${code}`, name: code, kind: 'Report code', text: summary, code: true })),
];
