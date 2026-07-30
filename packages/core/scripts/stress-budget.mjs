/**
 * Regenerate the committed stress budget.
 *
 * Runs the stress matrix with the writer test enabled so
 * `src/runtime/stress.budget.ts` reflects the current diagnostic counts. Use it
 * after a genuine fidelity fix, then commit the (smaller) numbers.
 */
import { spawnSync } from 'node:child_process';

const result = spawnSync(
  'npx',
  ['vitest', 'run', 'src/runtime/stress.test.ts', '-t', 'regenerates the budget file'],
  {
    stdio: 'inherit',
    shell: true,
    env: { ...process.env, GRAPHEIN_WRITE_STRESS_BUDGET: '1' },
  },
);

process.exit(result.status ?? 1);
