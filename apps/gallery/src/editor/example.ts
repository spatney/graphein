import type { AnySpec } from 'graphein';
import { withTheme } from '../lib/engine';
import type { ThemeName } from '../lib/theme';
import type { Story, StoryArgs } from '../stories/types';
import { withAwkwardData } from './awkward';

interface ExampleChoices {
  args: StoryArgs;
  dataCase: string;
  theme: ThemeName;
}

/** The spec an example has under these choices, before anyone edits it. */
export function exampleSpec(story: Story | null, { args, dataCase, theme }: ExampleChoices): AnySpec {
  const spec = withTheme(story ? story.spec(args) : BLANK, theme);
  return dataCase ? withAwkwardData(spec, dataCase) : spec;
}

/** What `/edit` starts from: small enough to read at once, and complete enough to change. */
const BLANK: AnySpec = {
  type: 'bar',
  title: 'Orders by weekday',
  data: [
    { day: 'Mon', orders: 132 },
    { day: 'Tue', orders: 148 },
    { day: 'Wed', orders: 161 },
    { day: 'Thu', orders: 157 },
    { day: 'Fri', orders: 214 },
    { day: 'Sat', orders: 286 },
    { day: 'Sun', orders: 239 },
  ],
  encoding: { x: { field: 'day' }, y: { field: 'orders' } },
};
