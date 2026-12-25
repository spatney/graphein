import type { AnySpec, ChartInstance, DashboardInstance } from 'graphein';
import type { ThemeName } from './theme';

/**
 * The library arrives in its own chunk, so the page can show its text and layout while
 * the charts load. Asking for it starts the download; asking again is free.
 */
let loading: Promise<typeof import('./engine-api')> | undefined;
export const engine = () => (loading ??= import('./engine-api'));

export type LiveChart = ChartInstance | DashboardInstance;

/** The spec in this theme. Themes written out as objects keep their overrides. */
export function withTheme<T extends AnySpec>(spec: T, theme: ThemeName): T {
  if (spec.theme && typeof spec.theme === 'object') return { ...spec, theme: { ...spec.theme, base: theme } };
  const { type, theme: _current, ...rest } = spec;
  // Next to the type, where a reader of the JSON will see it. Light is the default and goes without saying.
  return (theme === 'dark' ? { type, theme, ...rest } : { type, ...rest }) as unknown as T;
}

/** Mounts a chart or a dashboard, whichever the spec describes. */
export function mount(api: typeof import('./engine-api'), element: HTMLElement, spec: AnySpec, options?: { synchronous: boolean }): LiveChart {
  return spec.type === 'dashboard' ? api.renderDashboard(element, spec, options) : api.render(element, spec, options);
}
