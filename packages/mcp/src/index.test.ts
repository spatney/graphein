import { describe, it, expect } from 'vitest';
import * as api from './index.js';
import pkg from '../package.json';

describe('graphein-mcp public surface', () => {
  it('re-exports the server factory and version', () => {
    expect(typeof api.createServer).toBe('function');
    expect(api.VERSION).toBe(pkg.version);
  });

  it('re-exports the loop handlers', () => {
    expect(typeof api.critiqueChartHandler).toBe('function');
    expect(typeof api.listChartTypesHandler).toBe('function');
    expect(typeof api.renderChartHandler).toBe('function');
    expect(typeof api.validateChartHandler).toBe('function');
    expect(typeof api.repairChartHandler).toBe('function');
    expect(typeof api.recommendChartHandler).toBe('function');
    expect(typeof api.summarizeChartHandler).toBe('function');
  });

  it('re-exports CSV/TSV helpers', () => {
    expect(typeof api.parseTabularText).toBe('function');
    expect(typeof api.parseInlineData).toBe('function');
    expect(typeof api.TabularParseError).toBe('function');
  });

  it('re-exports the resource registry helpers', () => {
    expect(Array.isArray(api.RESOURCES)).toBe(true);
    expect(api.RESOURCES.length).toBeGreaterThan(0);
    expect(typeof api.readResourceFile).toBe('function');
    expect(typeof api.resourceByUri).toBe('function');
    // Every advertised resource resolves to a uri + name.
    for (const r of api.RESOURCES) {
      expect(typeof r.uri).toBe('string');
      expect(api.resourceByUri(r.uri)).toBeTruthy();
    }
  });

  it('rejects unadvertised resource file names', () => {
    expect(() => api.readResourceFile('../package.json')).toThrow(/Unknown Graphein MCP resource/);
  });
});
