/**
 * A small backend for `npm run gallery` and `vite preview`, so that the Agents page runs the
 * real packages:
 *
 *   POST /api/mcp/<tool>   runs a tool of graphein-mcp
 *   POST /api/draw         draws a spec with @graphein/node
 *
 * Every response has the header `x-graphein-backend`, which tells the page that there is a
 * server. The packages load on the first request, which keeps starting up quick. Without this
 * backend, on static hosting, the page runs the tools itself.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

type Body = Record<string, unknown>;

/** Named by a variable, so that bundling the Vite config leaves them alone. */
const PACKAGES = { node: '@graphein/node', mcp: 'graphein-mcp' };

let loading: Promise<{ node: typeof import('@graphein/node'); mcp: Record<string, unknown> }> | undefined;

/** Both packages, with the page's font at hand, so pictures match what the browser draws. */
const packages = () =>
  (loading ??= (async () => {
    const node = (await import(/* @vite-ignore */ PACKAGES.node)) as typeof import('@graphein/node');
    for (const weight of [400, 500, 600, 700]) node.GlobalFonts.registerFromPath(fileURLToPath(new URL(`../../scripts/fonts/Inter-${weight}.ttf`, import.meta.url)), 'Inter');
    return { node, mcp: (await import(/* @vite-ignore */ PACKAGES.mcp)) as Record<string, unknown> };
  })());

async function runTool(tool: string, input: Body): Promise<unknown> {
  const { mcp } = await packages();
  const handler = mcp[`${tool.replace(/_(\w)/g, (_match, letter: string) => letter.toUpperCase())}Handler`];
  if (typeof handler !== 'function') throw new Error(`There is no tool called ${tool}.`);
  // The page's visitors get no access to the files of the machine it runs on.
  return (handler as (input: Body, files: { roots: string[] }) => unknown)(input, { roots: [] });
}

async function draw({ spec, format, width, height }: Body): Promise<unknown> {
  const { node } = await packages();
  const size = { width: Number(width), height: Number(height) };
  const started = performance.now();
  const isSvg = format === 'svg';
  const drawn = isSvg ? node.renderToSVG(spec as never, size) : node.renderChart(spec as never, size);
  const file = 'svg' in drawn ? Buffer.from(drawn.svg) : drawn.png;
  return {
    src: `data:image/${isSvg ? 'svg+xml' : 'png'};base64,${file.toString('base64')}`,
    bytes: file.length,
    report: drawn.report,
    took: Math.round(performance.now() - started),
  };
}

async function read(request: IncomingMessage): Promise<Body> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Body;
}

async function answer(request: IncomingMessage, url: string): Promise<unknown> {
  if (request.method !== 'POST') return undefined;
  if (url === '/api/draw') return draw(await read(request));
  const tool = /^\/api\/mcp\/(\w+)$/.exec(url)?.[1];
  return tool ? runTool(tool, await read(request)) : undefined;
}

export function grapheinBackend(): Plugin {
  const middleware = (request: IncomingMessage, response: ServerResponse, next: () => void): void => {
    response.setHeader('x-graphein-backend', '1');
    const url = (request.url ?? '').split('?')[0];
    if (!url.startsWith('/api/')) return next();
    const send = (status: number, body: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    answer(request, url).then(
      (body) => (body === undefined ? send(404, { error: `There is nothing at ${url}.` }) : send(200, body)),
      (error: Error) => send(500, { error: error.message }),
    );
  };
  return {
    name: 'graphein-gallery-backend',
    configureServer: (server) => void server.middlewares.use(middleware),
    configurePreviewServer: (server) => void server.middlewares.use(middleware),
  };
}
