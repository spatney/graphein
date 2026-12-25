import { render, renderDashboard, validateSpec, type AnySpec, type ChartInstance, type DashboardInstance } from 'graphein';
import type { StressMutationId } from '../../../packages/core/src/runtime/stress.coverage';
import { withTheme } from './lib/engine';
import { loadShotRegistry, shotSpec } from './lib/shot-registry';

declare global {
  interface Window {
    __grapheinChart?: ChartInstance;
    __grapheinDashboard?: DashboardInstance;
    __grapheinShotIds?: string[];
    __grapheinVisuals?: { id: string; type: string; canonical: boolean }[];
    __grapheinEffectiveSpec?: AnySpec;
  }
}

const done = (state: 'true' | 'error') => document.body.setAttribute('data-shot-ready', state);
const isOn = (value: string | null) => value === '1' || value === 'true';

/**
 * Mounts one chart at `?shot=<id>` for the screenshot tests, at an exact size and without
 * animation. It leaves the instance on `window` and sets `data-shot-ready` once the fonts
 * have loaded and the drawing has settled.
 */
export async function mountShot(root: HTMLElement, params: URLSearchParams): Promise<void> {
  const id = params.get('shot') ?? '';
  const dataCase = (params.get('dataCase') ?? 'baseline') as StressMutationId;
  const theme = params.get('theme') === 'dark' ? 'dark' : 'light';

  document.documentElement.classList.toggle('theme-dark', theme === 'dark');
  const host = document.createElement('div');
  host.style.width = `${Number(params.get('w') ?? 720)}px`;
  host.style.height = `${Number(params.get('h') ?? 440)}px`;
  host.dataset.visualCase = dataCase;
  host.dataset.visualId = id;
  root.classList.add('shot-root');
  root.replaceChildren(host);

  const registry = await loadShotRegistry();
  const entries = [...registry.values()];
  window.__grapheinShotIds = entries.filter(({ canonical }) => canonical).map((entry) => entry.id);
  window.__grapheinVisuals = entries.map((entry) => ({ id: entry.id, type: entry.type, canonical: entry.canonical }));

  const entry = registry.get(id);
  if (!entry) {
    host.textContent = `Unknown shot: ${id}`;
    done('error');
    return;
  }

  // The page decides the size, so a chart must not bring its own.
  const { dimensions: _dimensions, ...rest } = withTheme(shotSpec(entry, dataCase), theme) as AnySpec & { dimensions?: unknown };
  const spec = {
    ...rest,
    theme: rest.theme ?? theme,
    animation: isOn(params.get('animation')),
    ...(isOn(params.get('sketch')) && { sketch: 'sketch' in rest ? rest.sketch : true }),
  } as AnySpec;
  window.__grapheinEffectiveSpec = spec;

  const { valid, errors } = validateSpec(spec);
  host.dataset.validation = valid ? 'valid' : 'invalid';
  if (!valid) {
    host.textContent = errors.map(({ path, message }) => `${path}: ${message}`).join('\n');
    done('true');
    return;
  }

  if (spec.type === 'dashboard') {
    // A page is as tall as its views need.
    host.style.minHeight = host.style.height;
    host.style.height = 'auto';
    window.__grapheinDashboard = renderDashboard(host, spec);
  } else window.__grapheinChart = render(host, spec);

  await document.fonts.ready;
  const settle = () => {
    if (host.querySelector('.graphein-root:not([data-graphein-ready="true"])')) requestAnimationFrame(settle);
    else done('true');
  };
  requestAnimationFrame(settle);
}
