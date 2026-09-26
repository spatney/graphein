/**
 * Generates the doc tables that must never drift from source:
 * - docs/spec-reference.md: the chart-type table (from the chart definitions
 *   registry + templates) and the diagnostics table (from the catalog);
 * - README.md: the MCP tool table (from the MCP server's tool metadata).
 *
 * Usage: `npm run gen:docs` (write) or `npm run gen:docs -- --check` (exit 1 on drift).
 * The drift test in runtime/diagnostics.test.ts calls `checkGeneratedDocs()`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGNOSTIC_CATALOG } from '../src/runtime/diagnostics';
import { chartDefinition } from '../src/spec/chartDefinitions';
import { listChartTypes } from '../src/spec/templates';
import { MCP_TOOL_METADATA } from '../../mcp/src/toolMetadata';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

// Compare and generate with LF endings so Windows checkouts (core.autocrlf) don't
// register as drift.
const read = (relative: string): string =>
  fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n');

const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function diagnosticsTable(): string {
  const rows = Object.entries(DIAGNOSTIC_CATALOG).sort(([a], [b]) => a.localeCompare(b));
  return [
    '| `code` | Severity | Meaning | What to do |',
    '| --- | --- | --- | --- |',
    ...rows.map(
      ([code, entry]) =>
        `| \`${code}\` | ${entry.severities.join(' / ')} | ${cell(entry.summary)} | ${cell(entry.whatToDo)} |`,
    ),
  ].join('\n');
}

export function chartTypesTable(): string {
  return [
    '| Type | Label | Purpose | Required channels/properties |',
    '| --- | --- | --- | --- |',
    ...listChartTypes().map(({ type, purpose, requiredChannels }) => {
      const required = requiredChannels.length ? requiredChannels.map((x) => `\`${x}\``).join(', ') : '—';
      return `| \`${type}\` | ${chartDefinition(type).label} | ${cell(purpose)} | ${required} |`;
    }),
  ].join('\n');
}

export function mcpToolsTable(): string {
  return [
    '| Tool | Title | Description |',
    '| --- | --- | --- |',
    ...MCP_TOOL_METADATA.map((tool) => `| \`${tool.name}\` | ${cell(tool.title)} | ${cell(tool.description)} |`),
  ].join('\n');
}

function replaceGenerated(text: string, name: string, content: string): string {
  const start = `<!-- generated:${name}:start -->`;
  const end = `<!-- generated:${name}:end -->`;
  const from = text.indexOf(start);
  const to = text.indexOf(end);
  if (from === -1 || to === -1 || to < from) throw new Error(`Missing generated markers for ${name}.`);
  return `${text.slice(0, from)}${start}\n${content}\n${text.slice(to)}`;
}

export function generatedDocs(): Record<string, string> {
  const spec = replaceGenerated(
    replaceGenerated(read('docs/spec-reference.md'), 'chart-types', chartTypesTable()),
    'diagnostics',
    diagnosticsTable(),
  );
  const readme = replaceGenerated(read('README.md'), 'mcp-tools', mcpToolsTable());
  return { 'docs/spec-reference.md': spec, 'README.md': readme };
}

/** Files whose generated sections differ from source (empty when in sync). */
export function checkGeneratedDocs(): string[] {
  return Object.entries(generatedDocs())
    .filter(([file, next]) => read(file) !== next)
    .map(([file]) => file);
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  if (process.argv.includes('--check')) {
    const drift = checkGeneratedDocs();
    if (drift.length) {
      console.error(`Generated docs are out of date: ${drift.join(', ')}. Run \`npm run gen:docs\` and commit the updated sections.`);
      process.exit(1);
    }
  } else {
    for (const [file, text] of Object.entries(generatedDocs())) fs.writeFileSync(path.join(root, file), text);
  }
}
