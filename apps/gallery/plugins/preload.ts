import type { Plugin } from 'vite';

interface First {
  /** Parts of font file names. */
  fonts: string[];
  /** The end of a module's path. Everything it imports comes with it. */
  module: string;
}

/**
 * Tells the browser about the first screen's fonts and the chart library as soon as it has
 * the page. It would otherwise find out only after running the first script.
 */
export function preload({ fonts, module }: First): Plugin {
  let base = '/';
  return {
    name: 'graphein-preload',
    apply: 'build',
    configResolved: (config) => {
      base = config.base;
    },
    transformIndexHtml(_html, { bundle = {} }) {
      const link = (file: string, attrs: Record<string, string | boolean>) => ({ tag: 'link', attrs: { ...attrs, crossorigin: true, href: base + file }, injectTo: 'head' as const });
      const chunks = Object.values(bundle).filter((file) => file.type === 'chunk');
      const wanted = new Set<string>();
      const add = (name: string) => {
        const chunk = chunks.find(({ fileName }) => fileName === name);
        if (!chunk || chunk.isEntry || wanted.has(name)) return;
        wanted.add(name);
        chunk.imports.forEach(add);
      };
      for (const { fileName, moduleIds } of chunks) if (moduleIds.some((id) => id.endsWith(module))) add(fileName);
      return [
        ...Object.keys(bundle)
          .filter((file) => fonts.some((name) => file.includes(name)))
          .map((file) => link(file, { rel: 'preload', as: 'font', type: 'font/woff2' })),
        ...[...wanted].map((file) => link(file, { rel: 'modulepreload' })),
      ];
    },
  };
}
