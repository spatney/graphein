import { fileURLToPath } from 'node:url';

/** The gallery's own font, so that text measures the same as in the browser, and on every platform. */
export const FONTS = ['400', '500', '600', '700'].map((weight) => ({
  path: fileURLToPath(new URL(`./fonts/Inter-${weight}.ttf`, import.meta.url)),
  family: 'Inter',
}));
