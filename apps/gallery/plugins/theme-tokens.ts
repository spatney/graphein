import type { Plugin } from 'vite';
import { resolveTheme } from '../../../packages/core/src/theme/tokens';

/**
 * The page's colors are the library's own theme tokens, so a chart sits on the page
 * without a seam. They go into index.html, together with the choice between light and
 * dark, so that neither waits for a script to load.
 */
function variables(name: 'light' | 'dark'): string {
  const { color } = resolveTheme(name);
  const values = {
    paper: color.background,
    surface: color.surface,
    ink: color.text,
    'ink-2': color.textMuted,
    rule: color.border,
    'rule-2': color.axis,
    focus: color.accent,
    good: color.positive,
    bad: color.negative,
  };
  return Object.entries(values)
    .map(([key, value]) => `--${key}:${value}`)
    .join(';');
}

const CHOOSE_THEME = `try{var t=localStorage.getItem('graphein.theme')}catch(e){}if(t==='dark'||(!t&&matchMedia('(prefers-color-scheme:dark)').matches))document.documentElement.classList.add('theme-dark')`;

export function themeTokens(): Plugin {
  return {
    name: 'graphein-theme-tokens',
    transformIndexHtml: {
      order: 'pre',
      handler: () => [
        {
          tag: 'style',
          children: `:root,.theme-light{${variables('light')};color-scheme:light}.theme-dark{${variables('dark')};color-scheme:dark}`,
          injectTo: 'head',
        },
        { tag: 'script', children: CHOOSE_THEME, injectTo: 'head' },
      ],
    },
  };
}

