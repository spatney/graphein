/**
 * File access for the tools: everything stays inside the directories the server
 * was started with, whatever path a caller asks for.
 */
import { lstatSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Where tools may read data and save charts. */
export interface FileAccess {
  /** Allowed directories; relative paths resolve against the first. Empty disables file access. */
  roots: readonly string[];
}

/** A path the server refuses, with a message the caller can act on. */
export class FileAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FileAccessError';
  }
}

/** Large enough for chart data; anything bigger should be aggregated first. */
const MAX_INPUT_BYTES = 50_000_000;
const DATA_EXTENSIONS = ['.json', '.jsonl', '.ndjson', '.csv', '.tsv', '.txt'];

/**
 * The `root` option, else GRAPHEIN_MCP_ROOT (separated like PATH), else the working
 * directory. Some clients start servers in `/`; that would expose the whole disk, so
 * there file access stays off until a root is named.
 */
export function resolveFileAccess(root?: string | readonly string[] | false): FileAccess {
  if (root === false) return { roots: [] };
  const configured = root === undefined ? (process.env.GRAPHEIN_MCP_ROOT?.split(delimiter) ?? []) : [root].flat();
  const roots = configured.filter(Boolean).map((path) => resolve(path));
  if (roots.length) return { roots };
  const cwd = process.cwd();
  return { roots: dirname(cwd) === cwd ? [] : [cwd] };
}

function contains(root: string, path: string): boolean {
  const inside = relative(root, path);
  return inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside);
}

/** The real location of `path` (or of its closest existing parent), with symbolic links followed. */
function realLocation(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    // Writing through a link whose target is missing would create that target.
    if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new FileAccessError(`"${path}" is a broken link.`);
    const parent = dirname(path);
    return parent === path ? path : join(realLocation(parent), relative(parent, path));
  }
}

function locate(path: string, access: FileAccess): string {
  if (access.roots.length === 0) {
    throw new FileAccessError('File access is off for this server. Pass the data inline, or start the server with --root <dir>.');
  }
  const requested = resolve(access.roots[0], path);
  const allowed = access.roots.flatMap((root) => [root, realLocation(root)]);
  // Decide on the text of the path before touching the disk, then on the real
  // location: a link inside the root may still point outside it.
  if (allowed.some((root) => contains(root, requested))) {
    const target = realLocation(requested);
    if (allowed.some((root) => contains(root, target))) return target;
  }
  throw new FileAccessError(`"${path}" is outside the allowed ${access.roots.length > 1 ? 'directories' : 'directory'} (${access.roots.join(', ')}). Start the server with --root <dir> to allow another one.`);
}

/** Read a data file as text. */
export function readInputFile(path: string, access: FileAccess): string {
  if (!DATA_EXTENSIONS.includes(extname(path).toLowerCase())) throw new FileAccessError(`"${path}" is not a data file. Supported: ${DATA_EXTENSIONS.join(', ')}.`);
  const target = locate(path, access);
  const stats = statSync(target, { throwIfNoEntry: false });
  if (!stats?.isFile()) throw new FileAccessError(`There is no file "${path}" in ${access.roots.join(', ')}.`);
  if (stats.size > MAX_INPUT_BYTES) {
    throw new FileAccessError(`"${path}" is ${Math.round(stats.size / 1e6)} MB; the limit is ${MAX_INPUT_BYTES / 1e6} MB. Aggregate or sample it first.`);
  }
  return readFileSync(target, 'utf8');
}

/** Where `path` may be written, checked before any work is spent on the content. */
export function resolveOutputFile(path: string, access: FileAccess): string {
  return locate(path, access);
}

/** Write to a path from {@link resolveOutputFile}, creating its folder if needed. */
export function saveFile(file: string, content: Buffer | string): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}
