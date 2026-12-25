import { useSyncExternalStore } from 'react';

export type ThemeName = 'light' | 'dark';

const KEY = 'graphein.theme';
const listeners = new Set<() => void>();

// index.html has already chosen, before the first paint.
let theme: ThemeName = document.documentElement.classList.contains('theme-dark') ? 'dark' : 'light';

function apply(next: ThemeName): void {
  if (next === theme) return;
  theme = next;
  document.documentElement.classList.toggle('theme-dark', next === 'dark');
  for (const listener of listeners) listener();
}

export function setTheme(next: ThemeName): void {
  apply(next);
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // Storage can be blocked. The choice then lasts until the page closes.
  }
}

function hasChosen(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (event) => {
  if (!hasChosen()) apply(event.matches ? 'dark' : 'light');
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useTheme = (): ThemeName => useSyncExternalStore(subscribe, () => theme);
