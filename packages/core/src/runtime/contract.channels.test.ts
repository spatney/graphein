import { describe, expect, it } from 'vitest';
import { CHART_TYPES, type ChartSpec, type ChartType } from '../spec/types';
import { chartDefinition } from '../spec/chartDefinitions';
import { listChartTypes, starterSpec } from '../spec/templates';
import { repairSpec } from '../spec/repair';
import { validateSpec } from '../spec/validate';
import { renderToContext } from './headless';
import { stressContext } from './stress.context';

const used = (type: ChartType): string[] => [...chartDefinition(type).encodingChannels, ...chartDefinition(type).optionalChannels];
const everyChannel = [...new Set(CHART_TYPES.flatMap(used))];
const charts = CHART_TYPES.filter((type) => used(type).length > 0 && type !== 'combo');

/** Everything a chart paints, as one comparable string. */
function painted(spec: ChartSpec): string {
  const { ctx } = stressContext(520, 340);
  const log: unknown[] = [];
  const recorder = new Proxy(ctx as unknown as Record<PropertyKey, unknown>, {
    get: (target, key) => {
      const member = target[key];
      return typeof member !== 'function' ? member : (...args: unknown[]) => {
        log.push(key, args.map((arg) => (typeof arg === 'number' ? Math.round(arg * 100) : typeof arg === 'string' ? arg : 0)));
        return member.apply(target, args);
      };
    },
    set: (target, key, value) => {
      if (typeof value !== 'object') log.push(key, value);
      target[key] = value;
      return true;
    },
  });
  renderToContext({ marks: recorder as unknown as CanvasRenderingContext2D, width: 520, height: 340 }, spec);
  return JSON.stringify(log);
}

function sample(type: ChartType): ChartSpec & { encoding: Record<string, unknown> } {
  const spec = starterSpec(type) as ChartSpec & { encoding: Record<string, unknown> };
  return { ...spec, data: spec.data!.map((row, i) => ({ ...row, name: 'abc'[i % 3], amount: 5 + ((i * 7) % 11), limit: 1000 })) };
}

describe('encoding channels', () => {
  it.each(charts)('%s reads the channels it is said to read, and no others', (type) => {
    const base = sample(type);
    const plain = painted(base);
    const changes = everyChannel.filter((channel) => base.encoding[channel] === undefined)
      .filter((channel) => ['name', 'amount', 'limit'].some((field) => painted({ ...base, encoding: { ...base.encoding, [channel]: { field } } } as ChartSpec) !== plain));
    const optional = used(type).filter((channel) => base.encoding[channel] === undefined);
    // A violin's axis makes room for bounds that validation says it doesn't draw.
    expect(changes.filter((channel) => type !== 'violin' || !/^y(Min|Max)$/.test(channel)).sort()).toEqual(optional.sort());
    expect(listChartTypes().find((info) => info.type === type)!.capabilities.fieldRoles.map(({ path }) => path).filter((path) => path.startsWith('encoding.')).sort())
      .toEqual(used(type).map((channel) => `encoding.${channel}`).sort());
  });

  it('are reported when a chart ignores them, with the channel that does the job', () => {
    const rows = [{ skill: 'Speed', who: 'Ann', score: 4 }, { skill: 'Speed', who: 'Bo', score: 2 }, { skill: 'Power', who: 'Ann', score: 3 }, { skill: 'Power', who: 'Bo', score: 5 }];
    const radar = { type: 'radar', data: rows, encoding: { category: { field: 'skill' }, value: { field: 'score' }, color: { field: 'who' } } };
    expect(validateSpec(radar).warnings).toEqual([expect.objectContaining({ path: 'encoding.color', suggestion: { kind: 'channel', candidates: ['series'] } })]);
    expect(repairSpec(radar).spec).toMatchObject({ encoding: { series: { field: 'who' } } });
    expect(repairSpec({ ...radar, type: 'histogram', encoding: { x: { field: 'score' }, color: { field: 'who' } } }).spec).toMatchObject({ encoding: { series: { field: 'who' } } });

    const funnel = { type: 'funnel', data: rows.slice(0, 2), encoding: { stage: { field: 'who' }, value: { field: 'score' }, color: { field: 'who' } } };
    expect(repairSpec(funnel).spec).toEqual({ ...funnel, encoding: { stage: { field: 'who' }, value: { field: 'score' } } });
    // A second quantity has nowhere to go, which is for the caller to settle.
    const shaded = validateSpec({ ...radar, encoding: { category: { field: 'skill' }, value: { field: 'score' }, series: { field: 'who' }, size: { field: 'score' } } }).warnings;
    expect(shaded).toEqual([expect.objectContaining({ path: 'encoding.size', fix: [{ op: 'remove', path: '/encoding/size' }] })]);
  });
});
