import { render, renderDashboard, validateSpec, type ChartInstance, type ChartSpec, type DashboardInstance, type DashboardSpec } from 'graphein';
import { applyChartTheme } from './lib/chart';
import { buildShotRegistry, shotSpec } from './lib/shot-registry';
import type { ThemeName } from './state/theme';
import type { StressMutationId } from '../../../packages/core/src/runtime/stress.coverage';

declare global {
  interface Window {
    __grapheinChart?: ChartInstance;
    __grapheinDashboard?: DashboardInstance;
    __grapheinShotIds?: string[];
    __grapheinVisuals?: { id: string; type: string; canonical: boolean }[];
    __grapheinEffectiveSpec?: ChartSpec | DashboardSpec;
  }
}

/**
 * Deterministic, chrome-free mount for `?shot=<id>` — used by the visual-test
 * harness (`tests/visual/*.mjs`). Sizes a single host to w×h, applies the
 * requested theme/sketch, disables animation, mounts the chart/dashboard,
 * exposes it on `window.__grapheinChart` / `__grapheinDashboard`, and flips
 * `data-shot-ready` once fonts have settled so screenshots are stable.
 */
export async function mountShot(root: HTMLElement, params: URLSearchParams): Promise<void> {
  const id = params.get('shot') ?? '';
  const w = Number(params.get('w') ?? 720);
  const h = Number(params.get('h') ?? 440);
  const theme = (params.get('theme') as ThemeName) === 'dark' ? 'dark' : 'light';
  const sketch = params.get('sketch') === '1' || params.get('sketch') === 'true';

  root.classList.add('shot-root');
  const registry = [...buildShotRegistry().values()];
  window.__grapheinShotIds = registry.filter((entry) => entry.canonical).map(({ id }) => id);
  window.__grapheinVisuals = registry.map(({ id, type, canonical }) => ({ id, type, canonical }));
  document.documentElement.classList.toggle('theme-dark', theme === 'dark');
  document.body.style.margin = '0';
  document.body.style.background = 'var(--bg)';

  const dataCase = (params.get('dataCase') ?? 'baseline') as StressMutationId;
  const entry = shotSpec(id, dataCase);
  const host = document.createElement('div');
  host.style.width = `${w}px`;
  host.style.height = `${h}px`;
  host.dataset.visualCase = dataCase;
  host.dataset.visualId = id;
  window.__grapheinChart?.destroy();
  window.__grapheinDashboard?.destroy();
  window.__grapheinChart = undefined;
  window.__grapheinDashboard = undefined;
  root.innerHTML = '';
  root.appendChild(host);

  if (!entry) {
    host.textContent = `Unknown shot: ${id}`;
    document.body.setAttribute('data-shot-ready', 'error');
    return;
  }

  const base = applyChartTheme(entry.spec, theme, sketch) as ChartSpec | DashboardSpec;
  const animation = params.get('animation') === '1';
  const spec = { ...(base as unknown as Record<string, unknown>), animation } as unknown as
    | ChartSpec
    | DashboardSpec;
  window.__grapheinEffectiveSpec = spec;
  const validation = validateSpec(spec);
  if (!validation.valid) {
    host.dataset.validation = 'invalid';
    host.textContent = validation.errors.map((error) => `${error.path}: ${error.message}`).join('\n');
    document.body.setAttribute('data-shot-ready', 'true');
    return;
  }
  host.dataset.validation = 'valid';

  if (entry.kind === 'dashboard') {
    window.__grapheinDashboard = renderDashboard(host, spec as DashboardSpec);
  } else {
    window.__grapheinChart = render(host, spec as ChartSpec);
  }

  try {
    await document.fonts.ready;
  } catch {
    /* fonts API unavailable — proceed */
  }
  await new Promise<void>((resolve) => {
    const settled = () => {
      if (host.querySelector('.graphein-root:not([data-graphein-ready="true"])')) {
        requestAnimationFrame(settled);
        return;
      }
      document.body.setAttribute('data-shot-ready', 'true');
      resolve();
    };
    requestAnimationFrame(settled);
  });
}
