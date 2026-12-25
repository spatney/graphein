import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/slim.ts', 'src/static.ts'],
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  external: ['react', 'react-dom', 'graphein'],
  target: 'es2021',
});
