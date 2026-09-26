import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const read = (relative) => fs.readFileSync(path.join(root, relative), 'utf8');
const write = (relative, text) => fs.writeFileSync(path.join(root, relative), text);

function parseListItems(src) {
  return src.split(',').map((part) => part.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean);
}

export function diagnosticsTable() {
  const src = read('packages/core/src/runtime/diagnostics.ts');
  const rows = [];
  const re = /'([^']+)': entry\(\[([^\]]*)\], '([^']*)', '([^']*)'/g;
  let m;
  while ((m = re.exec(src))) {
    rows.push({ code: m[1], severities: parseListItems(m[2]), summary: m[3], whatToDo: m[4] });
  }
  rows.sort((a, b) => a.code.localeCompare(b.code));
  return [
    '| `code` | Severity | Meaning | What to do |',
    '| --- | --- | --- | --- |',
    ...rows.map((row) => `| \`${row.code}\` | ${row.severities.join(' / ')} | ${row.summary} | ${row.whatToDo} |`),
  ].join('\n');
}

export function chartTypesTable() {
  const defs = read('packages/core/src/spec/chartDefinitions.ts');
  const templates = read('packages/core/src/spec/templates.ts');
  const purposes = new Map();
  for (const re of [/(\w+): metadata\('([^']+)'/g, /(\w+): slicer\('([^']+)'/g]) {
    let m;
    while ((m = re.exec(templates))) purposes.set(m[1], m[2]);
  }
  const rows = [];
  const re = /(\w+): def\(\{ label: '([^']+)'[\s\S]*?requiredChannels: \[([^\]]*)\]/g;
  let m;
  while ((m = re.exec(defs))) {
    rows.push({ type: m[1], label: m[2], purpose: purposes.get(m[1]) ?? '', required: parseListItems(m[3]) });
  }
  return [
    '| Type | Label | Purpose | Required channels/properties |',
    '| --- | --- | --- | --- |',
    ...rows.map((row) => `| \`${row.type}\` | ${row.label} | ${row.purpose} | ${row.required.length ? row.required.map((x) => `\`${x}\``).join(', ') : '—'} |`),
  ].join('\n');
}

export function mcpToolsTable() {
  const src = read('packages/mcp/src/toolMetadata.ts');
  const rows = [];
  const re = /\{\s*name: '([^']+)',\s*title: '([^']+)',\s*description: '([\s\S]*?)',\s*\}/g;
  let m;
  while ((m = re.exec(src))) rows.push({ name: m[1], title: m[2], description: m[3].replace(/\\'/g, "'") });
  return [
    '| Tool | Title | Description |',
    '| --- | --- | --- |',
    ...rows.map((row) => `| \`${row.name}\` | ${row.title} | ${row.description} |`),
  ].join('\n');
}

function replaceGenerated(text, name, content) {
  const start = `<!-- generated:${name}:start -->`;
  const end = `<!-- generated:${name}:end -->`;
  const block = `${start}\n${content}\n${end}`;
  if (!text.includes(start) || !text.includes(end)) throw new Error(`Missing generated markers for ${name}.`);
  return text.replace(new RegExp(`${start}[\\s\\S]*?${end}`, 'm'), block);
}

export function generatedDocs() {
  const spec = replaceGenerated(
    replaceGenerated(read('docs/spec-reference.md'), 'chart-types', chartTypesTable()),
    'diagnostics', diagnosticsTable(),
  );
  const readme = replaceGenerated(read('README.md'), 'mcp-tools', mcpToolsTable());
  return { 'docs/spec-reference.md': spec, 'README.md': readme };
}

export function checkGeneratedDocs() {
  const docs = generatedDocs();
  return Object.entries(docs).filter(([file, next]) => read(file) !== next).map(([file]) => file);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const drift = checkGeneratedDocs();
    if (drift.length) {
      console.error(`Generated docs are out of date: ${drift.join(', ')}. Run npm run gen:docs and commit the updated sections.`);
      process.exit(1);
    }
    process.exit(0);
  }
  const docs = generatedDocs();
  for (const [file, text] of Object.entries(docs)) write(file, text);
}
