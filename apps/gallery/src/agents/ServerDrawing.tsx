import type { AnySpec } from 'graphein';
import { useEffect, useState } from 'react';
import { save } from '../editor/files';
import { withTheme } from '../lib/engine';
import { useTheme } from '../lib/theme';
import { defaultSpec, storyById } from '../stories/registry';
import { CodeBlock } from '../ui/CodeBlock';
import { Rich } from '../ui/Rich';
import { drawImage, type Drawing, type ImageFormat } from './tools';

const SIZE = { width: 640, height: 340 };
const EXAMPLES = ['combo-revenue-conversion', 'line-forecast-interval', 'sankey-energy', 'table-order-health'].flatMap((id) => storyById(id) ?? []);

const CODE: Record<ImageFormat, string> = {
  png: `import { renderChart } from '@graphein/node';

const { png, report } = renderChart(spec, {
  width: ${SIZE.width},
  height: ${SIZE.height},
});`,
  svg: `import { renderToSVG } from '@graphein/node';

const { svg, report } = renderToSVG(spec, {
  width: ${SIZE.width},
  height: ${SIZE.height},
});`,
};

/** A picture made by `@graphein/node`, with no browser involved when there is a server to make it. */
export function ServerDrawing() {
  const theme = useTheme();
  const [id, setId] = useState(EXAMPLES[0].id);
  const [format, setFormat] = useState<ImageFormat>('png');
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  const [failure, setFailure] = useState('');
  const story = EXAMPLES.find((example) => example.id === id)!;

  useEffect(() => {
    let current = true;
    const spec: AnySpec = withTheme(defaultSpec(story), theme);
    setFailure('');
    drawImage(spec, format, SIZE).then(
      (next) => current && setDrawing(next),
      (error: Error) => current && setFailure(error.message),
    );
    return () => {
      current = false;
    };
  }, [story, format, theme]);

  const download = async () => save(await (await fetch(drawing!.src)).blob(), `${id}.${format}`);

  return (
    <section className="agents-row">
      <div className="grid grid-cols-1 content-start gap-4">
        <h2 className="text-20 font-semibold tracking-[-0.01em]">Draw charts on a server</h2>
        <p>
          <Rich>{'`@graphein/node` makes the same pictures for reports, emails and build pages, without a browser. [Get started](/guides/get-started) shows how to install it.'}</Rich>
        </p>
        <label className="flex items-center gap-2">
          Chart
          <select className="field min-w-0 flex-1" value={id} onChange={(event) => setId(event.target.value)}>
            {EXAMPLES.map((example) => (
              <option key={example.id} value={example.id}>
                {example.title}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-5">
          {(['png', 'svg'] as const).map((option) => (
            <label key={option} className="flex items-center gap-1.5">
              <input type="radio" name="format" checked={format === option} onChange={() => setFormat(option)} />
              {option.toUpperCase()}
            </label>
          ))}
          <button type="button" className="button ml-auto" disabled={!drawing} onClick={() => void download()}>
            Download {format.toUpperCase()}
          </button>
        </div>
        <CodeBlock code={CODE[format]} />
      </div>
      <figure className="max-w-[820px]">
        <div style={{ aspectRatio: `${SIZE.width} / ${SIZE.height}` }}>{drawing && <img src={drawing.src} alt={drawing.report.summary ?? story.title} className="block w-full" />}</div>
        <figcaption className="py-2 text-13 text-ink-2">
          <span role="status">
            {failure
              ? `Drawing failed: ${failure}`
              : drawing && `${Math.round(drawing.bytes / 1024)} KB, ${drawing.onServer ? `drawn by @graphein/node on this server in ${drawing.took} ms.` : 'drawn in your browser, because this copy of the site has no server.'}`}
          </span>
        </figcaption>
      </figure>
    </section>
  );
}
