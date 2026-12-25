/** The code around a spec: the few lines that put it on a page, in a component or in a file. */
import type { AnySpec, Datum } from 'graphein';
import { formatLiteral } from '../lib/json';

export const PLATFORMS = [
  { id: 'js', label: 'JavaScript', install: 'npm install graphein' },
  { id: 'react', label: 'React', install: 'npm install graphein @graphein/react' },
  { id: 'node', label: 'Node', install: 'npm install @graphein/node' },
] as const;

export type Platform = (typeof PLATFORMS)[number]['id'];

const MORE = /"(…[^"]+)"/g;

/** The spec with long data cut to its first rows, for reading. */
function shortened(spec: AnySpec): AnySpec {
  const cut = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(cut);
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => {
        if ((key === 'data' || key === 'features') && Array.isArray(item) && item.length > 4) {
          return [key, [...(item as Datum[]).slice(0, key === 'data' ? 3 : 0), `…${(item.length - (key === 'data' ? 3 : 0)).toLocaleString('en')} more`]];
        }
        return [key, key === 'data' ? item : cut(item)];
      }),
    );
  };
  return cut(spec) as AnySpec;
}

export function codeFor(platform: Platform, spec: AnySpec, { short = false } = {}): string {
  const literal = formatLiteral(short ? shortened(spec) : spec).replace(MORE, (whole, more: string) => (short ? `/* ${more} */` : whole));
  const isDashboard = spec.type === 'dashboard';
  if (platform === 'react') {
    const name = isDashboard ? 'Dashboard' : 'Chart';
    return `import { ${name} } from '@graphein/react';

const spec = ${literal};

export function My${name}() {
  return ${isDashboard ? `<${name} spec={spec} />` : `(
    <div style={{ height: 400 }}>
      <${name} spec={spec} />
    </div>
  )`};
}
`;
  }
  if (platform === 'node') {
    return `import { writeFileSync } from 'node:fs';
import { renderChart } from '@graphein/node';

const spec = ${literal};

const { png, report } = renderChart(spec, { width: 820, height: 460 });
writeFileSync('chart.png', png);
console.log(report.summary);
`;
  }
  const render = isDashboard ? 'renderDashboard' : 'render';
  return `import { ${render} } from 'graphein';

const spec = ${literal};

// #chart is an element with a height.
const chart = ${render}('#chart', spec);
`;
}
