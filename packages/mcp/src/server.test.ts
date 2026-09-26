import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { renderChart } from '@graphein/node';
import {
  critiqueChartHandler,
  listChartTypesHandler,
  renderChartHandler,
  validateChartHandler,
  repairChartHandler,
  recommendChartHandler,
  summarizeChartHandler,
} from './handlers.js';
import { createServer } from './create-server.js';

const lineSpec = {
  type: 'line',
  data: [
    { month: '2024-01', users: 4200 },
    { month: '2024-02', users: 4650 },
    { month: '2024-03', users: 6010 },
  ],
  encoding: { x: { field: 'month', type: 'temporal' }, y: { field: 'users' } },
  title: 'Monthly active users',
};

const kpiSpec = {
  type: 'kpi',
  data: [{ sales: 30 }, { sales: 12 }],
  value: { field: 'sales', aggregate: 'sum' },
  title: 'Total sales',
};

/** PNG bytes, base64-encoded, always begin with this prefix. */
const PNG_B64_PREFIX = 'iVBORw0KGgo';

function textPayload(result: { content: Array<Record<string, unknown>> }) {
  const block = result.content.find((c) => c.type === 'text');
  return JSON.parse(String(block?.text));
}

describe('handlers', () => {
  describe('opt-in presentation quality', () => {
    it.each([renderChartHandler, critiqueChartHandler])('retains a one-render default response', (handler) => {
      const out = handler({ spec: lineSpec, width: 480, height: 300, dpr: 1 });
      const payload = textPayload(out);
      expect(payload.rendered).toBe(true);
      expect(payload.quality).toBeUndefined();
      expect(payload.effectiveSpec).toBeUndefined();
      expect(JSON.parse(JSON.stringify(out.structuredContent))).toEqual(payload);
    });

    it.each([renderChartHandler, critiqueChartHandler])('returns selected spec/report and a bounded, JSON-safe history', (handler) => {
      const input = structuredClone(lineSpec);
      const out = handler({ spec: input, quality: true, width: 480, height: 300, dpr: 1 });
      const payload = textPayload(out);
      expect(payload.rendered).toBe(true);
      expect(payload.quality.evaluated).toBe(true);
      expect(payload.quality.renderPasses).toBeLessThanOrEqual(3);
      expect(payload.quality.iterations).toHaveLength(payload.quality.renderPasses);
      const selected = payload.quality.iterations.find((i: { pass: number }) => i.pass === payload.quality.selectedPass);
      expect(selected.report).toEqual(payload.report);
      expect(payload.effectiveSpec).toEqual(lineSpec);
      expect(payload.authoring.profile.rowCount).toBe(lineSpec.data.length);
      expect(payload.authoring.capabilities.aggregation.mode).toBe('rows');
      expect(input).toEqual(lineSpec);
      expect(JSON.parse(JSON.stringify(out.structuredContent))).toEqual(payload);
    });

    it.each([renderChartHandler, critiqueChartHandler])('reports invalid input without rendering or retrying', (handler) => {
      const out = handler({ spec: { type: 'line' }, repair: false, quality: true });
      const payload = textPayload(out);
      expect(out.isError).toBe(true);
      expect(out.content.some((c) => c.type === 'image')).toBe(false);
      expect(payload.stage).toBe('validate');
      expect(payload.quality).toMatchObject({ evaluated: false, renderPasses: 0, stopReason: 'invalid-spec' });
    });

    it('reports that malformed inline data never reached quality evaluation', () => {
      const out = renderChartHandler({
        spec: { ...lineSpec, data: 'month,users\n"2024-01,42' }, quality: true,
      });
      const payload = textPayload(out);
      expect(out.isError).toBe(true);
      expect(payload.stage).toBe('parse-data');
      expect(payload.quality).toMatchObject({ evaluated: false, renderPasses: 0, stopReason: 'invalid-spec' });
      expect(JSON.parse(JSON.stringify(out.structuredContent))).toEqual(payload);
    });

    it('does not apply explicit-domain or palette changes suggested by diagnostics', () => {
      const spec = {
        type: 'bar',
        data: [{ category: 'A', value: 2 }, { category: 'B', value: 5 }],
        palette: ['#223344', '#667788'],
        encoding: { x: { field: 'category' }, y: { field: 'value', scale: { domain: [2, 4] } } },
      };
      const payload = textPayload(critiqueChartHandler({ spec, quality: true, width: 480, height: 300, dpr: 1 }));
      expect(payload.effectiveSpec).toEqual(spec);
      expect(payload.report.diagnostics.some((d: { code: string }) => d.code === 'truncated-baseline')).toBe(true);
      expect(payload.quality.applied).toEqual([]);
      expect(payload.quality.rejected.length).toBeGreaterThan(0);
    });

    it('keeps data-aware repair a separate explicit request', () => {
      const spec = {
        type: 'bar', data: [{ region: 'North', sales: 12 }, { region: 'South', sales: 9 }],
        encoding: { x: { field: 'region' } },
      };
      const unchanged = textPayload(critiqueChartHandler({ spec, quality: true, repair: false }));
      expect(unchanged.rendered).toBe(false);
      expect(unchanged.repairsApplied).toEqual([]);
      const repaired = textPayload(critiqueChartHandler({ spec, quality: true, repairLevel: 'data', dpr: 1 }));
      expect(repaired.rendered).toBe(true);
      expect(repaired.effectiveSpec.encoding.y.field).toBe('sales');
      expect(repaired.repairDetails[0].rationale).toBeTruthy();
      expect(spec.encoding).toEqual({ x: { field: 'region' } });
    });

    it('uses one dashboard-wide budget and preserves view-scoped evidence', () => {
      const spec = {
        type: 'dashboard',
        views: [{ id: 'one', spec: kpiSpec }, { id: 'two', spec: lineSpec }],
      };
      const payload = textPayload(critiqueChartHandler({
        spec, quality: true, width: 640, height: 360, dpr: 1,
      }));
      expect(payload.type).toBe('dashboard');
      expect(payload.report.views.map((v: { id: string }) => v.id)).toEqual(['one', 'two']);
      expect(payload.quality.renderPasses).toBeLessThanOrEqual(3);
    });

    it('distinguishes supplied-input profiles from rows selected for headless rendering', () => {
      const spec = {
        type: 'bar',
        data: [{ category: 'A', value: 2 }, { category: 'B', value: 5 }],
        encoding: { x: { field: 'category' }, y: { field: 'value' } },
        params: [{
          name: 'category',
          select: { type: 'point', fields: ['category'] },
          value: { kind: 'set', field: 'category', values: ['A'] },
        }],
        filter: [{ param: 'category' }],
      };
      const payload = textPayload(critiqueChartHandler({
        spec, quality: true, width: 480, height: 300, dpr: 1,
      }));
      expect(payload.authoring.profile.rowCount).toBe(2);
      expect(payload.report.evidence.data.inputRows).toBe(1);
      expect(payload.report.markCount).toBe(1);
      expect(payload.effectiveSpec.data).toEqual(spec.data);
      expect(payload.quality.renderPasses).toBeLessThanOrEqual(3);
    });

    it('returns PNG bytes matching the selected effective spec after a real candidate attempt', () => {
      const input = {
        type: 'bar',
        data: Array.from({ length: 24 }, (_, i) => ({
          category: 'Total', value: i + 1, series: `A long series name ${i}`,
        })),
        encoding: { x: { field: 'category' }, y: { field: 'value' }, series: { field: 'series' } },
      };
      const out = renderChartHandler({ spec: input, quality: true, width: 380, height: 260, dpr: 1 });
      const payload = textPayload(out);
      expect(payload.quality.renderPasses).toBeGreaterThanOrEqual(2);
      expect(payload.quality.renderPasses).toBeLessThanOrEqual(3);
      const selected = renderChart(payload.effectiveSpec, { width: 380, height: 260, dpr: 1 });
      const image = out.content.find((c) => c.type === 'image');
      expect(image?.type === 'image' && image.data).toBe(selected.png.toString('base64'));
      expect(payload.report).toEqual(selected.report);
    });
  });

  describe('validateChartHandler', () => {
    it('preserves exact data evidence and caller-decision flags in validation and critique', () => {
      const spec = {
        type: 'bar',
        data: [{ category: 'A', value: 2 }, { category: 'B', value: 'bad' }],
        encoding: { x: { field: 'category' }, y: { field: 'value', type: 'quantitative' } },
      };
      const validation = textPayload(validateChartHandler({ spec }));
      const critique = textPayload(critiqueChartHandler({ spec, width: 480, height: 300, dpr: 1 }));
      for (const findings of [validation.warnings, critique.lint]) {
        const finding = findings.find((f: { rule: string }) => f.rule === 'data-invalid-values');
        expect(finding.requiresDecision).toBe(true);
        expect(finding.evidence).toEqual({
          inspectedRows: 2, present: 2, missing: 0, valid: 1, invalid: 1,
        });
      }
      expect(spec.data[1].value).toBe('bad');
    });

    it('passes a valid spec', () => {
      const out = validateChartHandler({ spec: lineSpec });
      expect(out.isError).toBe(false);
      const p = textPayload(out);
      expect(p.valid).toBe(true);
      expect(p.errors).toHaveLength(0);
    });

    it('reports errors with a fix patch for an unknown type', () => {
      const out = validateChartHandler({ spec: { ...lineSpec, type: 'bart' } });
      const p = textPayload(out);
      expect(p.valid).toBe(false);
      const typeErr = p.errors.find((e: { path: string }) => e.path === 'type');
      expect(typeErr).toBeTruthy();
      expect(typeErr.fix).toContainEqual({ op: 'replace', path: '/type', value: 'bar' });
      expect(typeErr.suggestion.candidates).toContain('bar');
    });
  });

  describe('repairChartHandler', () => {
    it('repairs a misspelled chart type to a valid spec', () => {
      const out = repairChartHandler({ spec: { ...lineSpec, type: 'bart' } });
      const p = textPayload(out);
      expect(p.valid).toBe(true);
      expect(p.applied).toContainEqual({ op: 'replace', path: '/type', value: 'bar' });
      expect(p.spec.type).toBe('bar');
    });

    it('leaves an already-valid spec untouched', () => {
      const out = repairChartHandler({ spec: lineSpec });
      const p = textPayload(out);
      expect(p.valid).toBe(true);
      expect(p.applied).toHaveLength(0);
    });

    it('can use data-aware repair and surfaces patch rationales', () => {
      const out = repairChartHandler({
        level: 'data',
        spec: {
          type: 'bar',
          data: [
            { region: 'North', sales: 120 },
            { region: 'South', sales: 95 },
          ],
          encoding: { x: { field: 'region' } },
        },
      });
      const p = textPayload(out);
      expect(p.valid).toBe(true);
      expect(p.level).toBe('data');
      expect(p.applied).toContainEqual({
        op: 'add',
        path: '/encoding/y',
        value: expect.objectContaining({ field: 'sales' }),
      });
      expect(p.appliedDetails[0].rationale).toMatch(/inferred from data shape/);
    });
  });

  describe('listChartTypesHandler', () => {
    it('returns chart metadata with starter specs', () => {
      const out = listChartTypesHandler();
      const p = textPayload(out);
      expect(p.ok).toBe(true);
      const line = p.chartTypes.find((t: { type: string }) => t.type === 'line');
      expect(line.purpose).toMatch(/Trend/i);
      expect(line.requiredChannels).toEqual(expect.arrayContaining(['x', 'y']));
      expect(line.example.type).toBe('line');
      expect(Array.isArray(line.example.data)).toBe(true);
      expect(line.capabilities.aggregation.mode).toBe('rows');
      expect(Array.isArray(line.capabilities.fieldRoles)).toBe(true);
      expect(Array.isArray(line.capabilities.requirements)).toBe(true);
    });
  });

  describe('summarizeChartHandler', () => {
    it('produces deterministic prose for a valid spec', () => {
      const out = summarizeChartHandler({ spec: lineSpec });
      expect(out.isError).toBe(false);
      const block = out.content.find((c) => c.type === 'text');
      expect(String(block?.text).length).toBeGreaterThan(0);
      expect(String(block?.text)).toMatch(/users/i);
    });

    it('refuses an invalid spec', () => {
      const out = summarizeChartHandler({ spec: { ...lineSpec, type: 'bart' } });
      expect(out.isError).toBe(true);
    });
  });

  describe('renderChartHandler', () => {
    it('renders a valid spec to a PNG plus a critique', () => {
      const out = renderChartHandler({ spec: lineSpec, width: 640, height: 360, dpr: 1 });
      expect(out.isError).toBe(false);
      const img = out.content.find((c) => c.type === 'image') as
        | { data: string; mimeType: string }
        | undefined;
      expect(img).toBeTruthy();
      expect(img?.mimeType).toBe('image/png');
      expect(img?.data.startsWith(PNG_B64_PREFIX)).toBe(true);
      const p = textPayload(out);
      expect(p.rendered).toBe(true);
      expect(p.type).toBe('line');
      expect(p.pixelSize).toEqual({ width: 640, height: 360 });
      expect(typeof p.summary).toBe('string');
      expect(Array.isArray(p.diagnostics)).toBe(true);
      expect(p.marks).toBeGreaterThan(0);
    });

    it('returns a tool error for invalid render size options without crashing', () => {
      const out = renderChartHandler({ spec: lineSpec, dpr: 0 });
      expect(out.isError).toBe(true);
      expect(out.content.some((c) => c.type === 'image')).toBe(false);
      const p = textPayload(out);
      expect(p).toMatchObject({ ok: false, rendered: false, stage: 'options' });
      expect(p.message).toMatch(/dpr.*between 0.25 and 4/);
    });

    it('returns a tool error for unsafe total pixel counts', () => {
      const out = renderChartHandler({ spec: lineSpec, width: 8192, height: 8192, dpr: 2 });
      expect(out.isError).toBe(true);
      const p = textPayload(out);
      expect(p.stage).toBe('options');
      expect(p.message).toMatch(/pixel cap/);
    });

    it('returns errors with fixes (no image) for an unrepairable spec', () => {
      const out = renderChartHandler({ spec: { type: 'line' }, repair: false });
      expect(out.isError).toBe(true);
      expect(out.content.some((c) => c.type === 'image')).toBe(false);
      const p = textPayload(out);
      expect(p.rendered).toBe(false);
      expect(p.stage).toBe('validate');
      expect(p.errors.length).toBeGreaterThan(0);
    });

    it('labels a spec with no type as "(missing)"', () => {
      const out = renderChartHandler({ spec: { data: [{ a: 1 }] }, repair: false });
      expect(out.isError).toBe(true);
      const p = textPayload(out);
      expect(p.stage).toBe('validate');
      expect(p.type).toBe('(missing)');
    });

    it('auto-repairs a fixable spec before rendering', () => {
      const out = renderChartHandler({ spec: { ...lineSpec, type: 'bart' }, dpr: 1 });
      expect(out.isError).toBe(false);
      const p = textPayload(out);
      expect(p.rendered).toBe(true);
      expect(p.type).toBe('bar');
      expect(p.repairsApplied).toContainEqual({ op: 'replace', path: '/type', value: 'bar' });
    });

    it('rasterizes a (formerly DOM-only) kpi to an image + report', () => {
      const out = renderChartHandler({ spec: kpiSpec });
      expect(out.isError).toBe(false);
      expect(out.content.some((c) => c.type === 'image')).toBe(true);
      const p = textPayload(out);
      expect(p.rendered).toBe(true);
      expect(p.type).toBe('kpi');
    });

    it('accepts CSV text in spec.data', () => {
      const out = renderChartHandler({
        spec: { ...lineSpec, data: 'month,users\n2024-01,4200\n2024-02,4650' },
        dpr: 1,
      });
      expect(out.isError).toBe(false);
      expect(out.content.some((c) => c.type === 'image')).toBe(true);
    });
  });

  describe('critiqueChartHandler', () => {
    it('returns report-only diagnostics without a PNG', () => {
      const out = critiqueChartHandler({ spec: lineSpec, width: 480, height: 300, dpr: 1 });
      expect(out.isError).toBe(false);
      expect(out.content.some((c) => c.type === 'image')).toBe(false);
      const p = textPayload(out);
      expect(p.rendered).toBe(true);
      expect(p.type).toBe('line');
      expect(p.pixelSize).toEqual({ width: 480, height: 300 });
      expect(p.report.ok).toBeTypeOf('boolean');
      expect(typeof p.summary).toBe('string');
    });
  });

  describe('recommendChartHandler', () => {
    it('returns core profile/decision evidence and honors a non-transforming target size', () => {
      const before = structuredClone(lineSpec.data);
      const out = recommendChartHandler({ data: lineSpec.data, targetSize: { width: 240, height: 160 } });
      const p = textPayload(out);
      expect(p.profile).toMatchObject({ rowCount: 3, sampling: { mode: 'exact', inspectedRows: 3 } });
      expect(['ready', 'needs-decision']).toContain(p.status);
      expect(p.recommendations[0].evidence.targetSize).toEqual({ width: 240, height: 160 });
      expect(p.recommendations[0].spec.data).toEqual(lineSpec.data);
      expect(lineSpec.data).toEqual(before);
      expect(JSON.parse(JSON.stringify(out.structuredContent))).toEqual(p);
    });

    it('finds fields beyond the first row without treating missing values as zero', () => {
      const p = textPayload(recommendChartHandler({
        data: [{ category: 'A' }, { category: 'B', sales: 10 }],
      }));
      expect(p.profile.columns.find((c: { field: string }) => c.field === 'sales'))
        .toMatchObject({ present: 1, missing: 1 });
      expect(p.findings.length).toBeGreaterThan(0);
    });

    it('reports no-candidate explicitly rather than inventing a chart for empty data', () => {
      const p = textPayload(recommendChartHandler({ data: [] }));
      expect(p.status).toBe('no-candidate');
      expect(p.recommendations).toEqual([]);
      expect(p.profile.rowCount).toBe(0);
      expect(p.findings.some((f: { requiresDecision: boolean }) => f.requiresDecision)).toBe(true);
    });

    it('accepts CSV text data', () => {
      const out = recommendChartHandler({
        data: 'month,users\n2024-01,4200\n2024-02,4650\n2024-03,6010',
        intent: 'trend',
      });
      const p = textPayload(out);
      expect(p.ok).toBe(true);
      expect(p.recommendations.length).toBeGreaterThan(0);
      expect(p.recommendations[0].spec.data[0].users).toBe(4200);
    });
  });
});

describe('createServer (in-memory round trip)', () => {
  async function connected() {
    const server = createServer();
    const client = new Client({ name: 'test-client', version: '0.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return { server, client };
  }

  it('advertises the loop tools', async () => {
    const { client } = await connected();
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual([
      'critique_chart',
      'list_chart_types',
      'recommend_chart',
      'render_chart',
      'repair_chart',
      'summarize_chart',
      'validate_chart',
    ]);
  });

  it('advertises recommend_chart intent as an enum', async () => {
    const { client } = await connected();
    const { tools } = await client.listTools();
    const recommend = tools.find((t) => t.name === 'recommend_chart');
    const schema = recommend?.inputSchema as {
      properties?: { intent?: { enum?: string[]; description?: string } };
    };
    expect(schema.properties?.intent?.enum).toEqual([
      'trend',
      'comparison',
      'distribution',
      'relationship',
      'composition',
    ]);
    expect(schema.properties?.intent?.description).toMatch(/analytical intent/i);
  });

  it('advertises and accepts opt-in quality while rejecting budgets above three', async () => {
    const { client, server } = await connected();
    try {
      const { tools } = await client.listTools();
      for (const name of ['render_chart', 'critique_chart']) {
        const tool = tools.find((t) => t.name === name);
        expect(tool?.inputSchema.properties).toHaveProperty('quality');
        expect(tool?.inputSchema.properties).toHaveProperty('repairLevel');
      }
      const out = await client.callTool({
        name: 'critique_chart', arguments: { spec: lineSpec, quality: { maxPasses: 1 }, dpr: 1 },
      });
      const payload = textPayload(out as { content: Array<Record<string, unknown>> });
      expect(payload.quality.renderPasses).toBe(1);
      expect(payload.quality.maxPasses).toBe(1);
      const rejected = await client.callTool({
        name: 'critique_chart', arguments: { spec: lineSpec, quality: { maxPasses: 4 } },
      });
      expect(rejected.isError).toBe(true);
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('renders a chart end to end, returning an image and a critique', async () => {
    const { client } = await connected();
    const res = (await client.callTool({
      name: 'render_chart',
      arguments: { spec: lineSpec, width: 480, height: 300, dpr: 1 },
    })) as { isError?: boolean; content: Array<Record<string, unknown>> };
    expect(res.isError).toBeFalsy();
    const img = res.content.find((c) => c.type === 'image') as { data: string } | undefined;
    expect(img?.data.startsWith(PNG_B64_PREFIX)).toBe(true);
    const payload = JSON.parse(String(res.content.find((c) => c.type === 'text')?.text));
    expect(payload.rendered).toBe(true);
    expect(payload.type).toBe('line');
  });

  it('serves the schema + guide resources at runtime', async () => {
    const { client } = await connected();
    const { resources } = await client.listResources();
    const uris = resources.map((r) => r.uri).sort();
    expect(uris).toEqual(['graphein://agent-guide', 'graphein://schema', 'graphein://spec-reference']);

    const schema = await client.readResource({ uri: 'graphein://schema' });
    const parsed = JSON.parse(String((schema.contents[0] as { text?: string }).text));
    expect(parsed.$defs).toBeTruthy();
    expect(typeof parsed.$id).toBe('string');

    const guide = await client.readResource({ uri: 'graphein://agent-guide' });
    expect(String((guide.contents[0] as { text?: string }).text)).toMatch(/Graphein/);
  });

  it('exposes a create_chart prompt that teaches the workflow', async () => {
    const { client } = await connected();
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain('create_chart');
    const prompt = await client.getPrompt({
      name: 'create_chart',
      arguments: { goal: 'monthly active users' },
    });
    const text = String((prompt.messages[0].content as { text?: string }).text);
    expect(text).toMatch(/monthly active users/);
    expect(text).toMatch(/render_chart/);
  });
});
