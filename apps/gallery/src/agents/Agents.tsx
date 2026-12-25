import { useState } from 'react';
import { usePageTitle } from '../lib/title';
import { CodeBlock } from '../ui/CodeBlock';
import type { CodeLanguage } from '../ui/highlight';
import { Rich } from '../ui/Rich';
import './agents.css';
import { Console } from './Console';
import { ServerDrawing } from './ServerDrawing';

const command = { command: 'npx', args: ['-y', 'graphein-mcp'] };

const CLIENTS: { name: string; where: string; language: CodeLanguage; code: string }[] = [
  { name: 'Claude Code', where: 'Run this once in a terminal.', language: 'bash', code: 'claude mcp add graphein -- npx -y graphein-mcp' },
  { name: 'Codex', where: 'Run this once in a terminal.', language: 'bash', code: 'codex mcp add graphein -- npx -y graphein-mcp' },
  { name: 'GitHub Copilot CLI', where: 'Goes into `~/.copilot/mcp-config.json`.', language: 'json', code: servers('mcpServers', { type: 'local', ...command, tools: ['*'] }) },
  { name: 'VS Code', where: 'Goes into `.vscode/mcp.json` in your project.', language: 'json', code: servers('servers', { type: 'stdio', ...command }) },
  { name: 'Cursor', where: 'Goes into `.cursor/mcp.json` in your project.', language: 'json', code: servers('mcpServers', command) },
  { name: 'Claude Desktop', where: 'Goes into `claude_desktop_config.json`. Settings, Developer, Edit Config opens it.', language: 'json', code: servers('mcpServers', command) },
];

function servers(key: string, server: object): string {
  return JSON.stringify({ [key]: { graphein: server } }, null, 2).replace(/\[\s+([^\]]*?)\s+\]/g, (_match, items: string) => `[${items.replace(/\s*\n\s*/g, ' ')}]`);
}

function Setup() {
  const [name, setName] = useState(CLIENTS[0].name);
  const client = CLIENTS.find((item) => item.name === name)!;
  return (
    <section className="agents-row">
      <div>
        <h2 className="text-20 font-semibold tracking-[-0.01em]">Add it to your agent</h2>
        <fieldset className="mt-3 grid grid-cols-2 gap-2 md:grid-cols-1">
          <legend className="sr-only">Client</legend>
          {CLIENTS.map((item) => (
            <label key={item.name} className="flex w-fit items-center gap-2">
              <input type="radio" name="client" checked={item.name === name} onChange={() => setName(item.name)} />
              {item.name}
            </label>
          ))}
        </fieldset>
      </div>
      <div className="md:min-h-[236px]">
        <p className="mb-3">
          <Rich>{client.where}</Rich>
        </p>
        <CodeBlock code={client.code} language={client.language} />
      </div>
    </section>
  );
}

export function Agents() {
  usePageTitle('Agents · Graphein');
  return (
    <div className="px-4 py-8 md:px-5 md:py-10">
      <h1 className="title text-34">Agents</h1>
      <p className="mt-3 max-w-[68ch] text-16">
        <Rich>
          {'A coding agent writes a chart as JSON, but can’t see how it looks. The `graphein-mcp` server draws the chart for it, reports what came out, and repairs what is wrong, in a single call. It also hands over the schema and the guides, so the agent doesn’t have to know the library beforehand.'}
        </Rich>
      </p>

      <h2 className="mb-3 mt-8 text-20 font-semibold tracking-[-0.01em]">Try the tools</h2>
      <Console />
      <Setup />
      <ServerDrawing />
    </div>
  );
}
