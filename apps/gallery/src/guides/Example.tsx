import { Chart, Dashboard } from '@graphein/react';
import { StaticChart } from '@graphein/react/static';
import { Link } from 'react-router-dom';
import { withTheme } from '../lib/engine';
import { briefJson } from '../lib/json';
import { useTheme } from '../lib/theme';
import { highlight } from '../ui/highlight';
import { Rich } from '../ui/Rich';
import { examples } from './examples';

/** A spec longer than this is folded, so that the text around it stays together. */
const LINES = 26;

/** A live chart with its caption and its spec. */
export function Example({ name, caption }: { name: string; caption: string }) {
  const theme = useTheme();
  const { spec, height = 320, folded, isStatic } = examples[name];
  const themed = withTheme(spec, theme);
  const json = briefJson(spec);

  return (
    <figure className="example">
      {themed.type === 'dashboard' ? (
        <Dashboard spec={themed} />
      ) : isStatic ? (
        <StaticChart spec={themed} width={720} height={height} className="[&>svg]:h-auto [&>svg]:w-full" />
      ) : (
        <Chart spec={themed} style={{ height }} />
      )}
      <figcaption>
        <span>
          <Rich>{caption}</Rich>
        </span>
        <Link to={`/charts/guide-${name}`} className="link shrink-0">
          Open in the editor
        </Link>
      </figcaption>
      <details open={!folded && json.split('\n').length <= LINES}>
        <summary>Spec</summary>
        <pre className="syntax" tabIndex={0} role="region" aria-label={`Spec: ${caption}`} dangerouslySetInnerHTML={{ __html: highlight(json, 'json') }} />
      </details>
    </figure>
  );
}
