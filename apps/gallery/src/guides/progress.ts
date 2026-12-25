import { useSyncExternalStore } from 'react';

const KEY = 'graphein.learn.progress.v1';

function read(): ReadonlySet<string> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return new Set(Array.isArray(saved) ? saved.map(String) : []);
  } catch {
    return new Set();
  }
}

let done = read();
const listeners = new Set<() => void>();

function set(next: ReadonlySet<string>): void {
  done = next;
  try {
    localStorage.setItem(KEY, JSON.stringify([...next]));
  } catch {
    // Without storage, progress lasts until the page closes.
  }
  for (const listener of listeners) listener();
}

export const complete = (chapter: string): void => {
  if (!done.has(chapter)) set(new Set([...done, chapter]));
};

export const startOver = (): void => set(new Set());

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The chapters the reader has finished. */
export const useProgress = (): ReadonlySet<string> => useSyncExternalStore(subscribe, () => done);
