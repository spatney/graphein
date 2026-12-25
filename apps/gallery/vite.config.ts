import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import { apiDocs } from './plugins/api-docs';
import { preload } from './plugins/preload';
import { themeTokens } from './plugins/theme-tokens';
import { grapheinBackend } from './src/server/backend';

const source = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // Default to root for dev/preview/visual-tests; the Pages build sets
  // GALLERY_BASE=/graphein/ so assets resolve under the project subpath.
  base: process.env.GALLERY_BASE ?? '/',
  plugins: [
    react(),
    tailwindcss(),
    themeTokens(),
    preload({ fonts: ['inter-latin-wght', 'libre-franklin-latin-wght'], module: 'src/lib/engine-api.ts' }),
    apiDocs(),
    grapheinBackend(),
  ],
  resolve: {
    // The workspace packages' TypeScript source, so edits hot-reload without a build step.
    alias: [
      { find: /^graphein$/, replacement: source('../../packages/core/src/index.ts') },
      { find: /^@graphein\/react$/, replacement: source('../../packages/react/src/index.ts') },
      { find: /^@graphein\/react\/static$/, replacement: source('../../packages/react/src/static.ts') },
      // The MCP tools draw with @graphein/node. In the page they draw on a canvas instead.
      { find: /^@graphein\/node$/, replacement: source('./src/agents/browser-renderer.ts') },
      { find: /^\.\/(files|resources)\.js$/, replacement: source('./src/agents/browser-$1.ts') },
    ],
  },
  server: {
    port: 4317,
    strictPort: true,
  },
  preview: {
    port: 4317,
    strictPort: true,
  },
  build: {
    target: 'es2021',
    chunkSizeWarningLimit: 1400,
  },
});
