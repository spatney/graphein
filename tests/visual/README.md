# Visual regression tests

The Playwright suite checks geometry, accessibility, keyboard interaction, resize, selection
cleanup, entrance/update animation, reduced motion, and the gallery site itself. It also
compares every canonical gallery shot id exposed by `window.__grapheinShotIds` in both light
and dark themes. Baselines live in `__shots__/<id>__<theme>.png`.

`gallery.spec.ts` checks the **exact** committed PNG inventory against the registry, so
removing a story cannot silently remove its screenshot coverage. `quality.spec.ts` checks
the complete public type inventory (including all five slicers and dashboards), then runs
a bounded fifteen-fixture hostile/resize subset with canvas-call, pixel, DOM, overflow, and
renderer-evidence assertions. Intentional table/list/dashboard scrolling is not page overflow.
Dense cases do not create additional golden images.

`site.spec.ts` drives the gallery the way a reader does: filters and search with their state in
the address, the keyboard-only path to a copied spec, completion and quick fixes in the editor,
awkward data and sizes, links that carry an edited spec, exports, the tutorial's checks, the
reference, every MCP tool with and without the development backend, old addresses, and every
route at 390 pixels.

`lifecycle.spec.ts` enforces the accessibility and motion contracts previously exercised
only by the standalone `a11y-check.mjs`, `anim-check.mjs`, and `anim-update-check.mjs` scripts.
Motion checks explicitly request `?animation=1`, prove intermediate frames exist (including
DOM KPI count-up), and compare final frames within the same browser to an animation-disabled
reference. The three legacy commands now invoke these same tests (and accept flags such as
`--list`), so manual and CI checks cannot drift. Ordinary `?shot=` requests remain
animation-free for stable PNGs.

`.gitignore` deliberately tracks **only** `*__light.png` and `*__dark.png` under `__shots__/`.
Those files, two for every canonical story, are the CI contract and must be committed; everything else in that directory
(marketing montages, animation frames) is regenerable scratch and stays ignored.
Keep manual comparison/evidence bundles in `__shots__\_quality-artifacts\` (also ignored):
Playwright clears `test-results` before each run, so it is not durable storage for a reviewed
Linux comparison or cross-agent diagnostic report.

Baselines are canonical only when rendered in the pinned Linux Playwright container used by
CI. Do not update committed baselines from Windows or macOS — text rasterization and browser
fonts differ enough to cause noisy diffs.

## Regenerating baselines after an intentional visual change

Run from the repository root. The container copies the sources in and writes **only** the
resulting PNGs back out:

```powershell
docker run --rm `
  -v "${PWD}:/src:ro" `
  -v "${PWD}/tests/visual/__shots__:/out" `
  -e CI=1 mcr.microsoft.com/playwright:v1.61.1-noble `
  bash -lc "set -euo pipefail; mkdir -p /work; cd /src; tar --exclude=node_modules --exclude='*/node_modules' --exclude=.git --exclude=dist --exclude='*/dist' --exclude=coverage --exclude='*/coverage' --exclude=test-results --exclude=playwright-report -cf - . | (cd /work && tar -xf -); cd /work; npm ci; npm run build; npm run build --workspace @graphein/gallery; npm run test:update --workspace @graphein/visual; cp -f /work/tests/visual/__shots__/*.png /out/"
```

Then review the changed PNGs and verify them with a clean run (no `/out` mount, no
`test:update`). When the change **adds** canonical stories, the first update run reports one
expected failure — `gallery.spec.ts` sees the new ids before their PNGs are committed — and
`set -euo pipefail` then skips the copy. For that run, write the update step as
`(npm run test:update --workspace @graphein/visual || true)` so the new PNGs are still copied
out; the clean run below must then pass in full.

```powershell
docker run --rm `
  -v "${PWD}:/src:ro" `
  -e CI=1 mcr.microsoft.com/playwright:v1.61.1-noble `
  bash -lc "set -euo pipefail; mkdir -p /work; cd /src; tar --exclude=node_modules --exclude='*/node_modules' --exclude=.git --exclude=dist --exclude='*/dist' --exclude=coverage --exclude='*/coverage' --exclude=test-results --exclude=playwright-report -cf - . | (cd /work && tar -xf -); cd /work; npm ci; npm run build; npm run build --workspace @graphein/gallery; npm test --workspace @graphein/visual"
```

Two details matter, and both bite if you change the command:

- **Copy the sources in; don't bind-mount the repo read-write.** Every workspace here has its
  own `node_modules`, so running `npm ci` against a mounted host tree replaces the host's
  native binaries (esbuild, rollup, `@napi-rs/canvas`) with Linux builds and breaks the
  Windows/macOS toolchain until you reinstall.
- **Don't install browsers.** The pinned image already ships the Chromium build matching
  `@playwright/test@1.61.1`, so an extra `playwright install` is unnecessary — and a bare
  `npx playwright install` fails in this workspace layout because the binary isn't hoisted to
  the repo root.
- **Match CI's Node version for the final verification.** CI uses Node 22; the pinned
  image currently defaults to Node 24. The verified run installed `node@22` and `npm@10`
  under `.ci-tools` in the isolated Linux project copy, then prepended
  `/work/.ci-tools/node_modules/.bin` to its `PATH` before `npm ci` and the builds.
  This is container-only tooling, not a project dependency or a host installation.

For a **read-only full comparison sweep** before reviewing changes, pass
`-e GRAPHEIN_VISUAL_REVIEW=1` to the pinned container and select `--grep @canonical`.
This records all mismatches instead of stopping at the first; it uses the same pixel
tolerance as the normal stable screenshot assertions and still fails on differences.
Export its `tests/visual/test-results` to the ignored `_quality-artifacts` directory for
review. Do not copy actual images into the tracked baseline directory until reviewed.
For the final all-image verification, `GRAPHEIN_VISUAL_REVIEW=stable` keeps the normal
locator screenshot stabilization and tolerances while collecting every failure. CI's
default behavior remains unchanged.

## Local iteration

On Windows/macOS run the noncanonical behavioral checks:

```powershell
npm run test:behavior --workspace @graphein/visual
# A bounded selector while iterating:
npm test --workspace @graphein/visual -- --grep "hostile|editor"
```

Playwright starts, probes, and tears down an attached gallery server when needed. Set
`GRAPHEIN_GALLERY` only to deliberately reuse a server you manage. These checks do not update
goldens. Canonical comparisons are skipped off Linux and snapshot-update flags are rejected
off Linux; Linux baselines still require the pinned container, not an arbitrary host.
Set `GRAPHEIN_VISUAL_PORT` to use a separate managed server without disturbing an existing
dev server. For an already-built, noncanonical Windows preview check:

```powershell
$env:CI = '1'
$env:GRAPHEIN_VISUAL_PORT = '4327'
npm run test:behavior --workspace @graphein/visual -- --retries=0
Remove-Item Env:CI, Env:GRAPHEIN_VISUAL_PORT
```

## Shared quality contract and gallery cases

The test-only `packages\core\src\runtime\stress.coverage.ts` inventory declares every public
type's field roles, applicable data mutations/config variants, expected validation/render
outcome, and exclusion reasons. `stress.fixtures.ts` expands it without dropping invalid
variants behind validation filters. Baseline and ordinary cases retain all eight size/theme
pairs; configuration variants and 1k/10k inputs use a bounded small/dark + full/light subset;
100k inputs and intentionally invalid configs use full/light only. Invalid configs are
validated but never rendered. `dashboardStress.fixtures.ts` separately declares layouts,
view identities, child-type coverage, and static-output limitations.

Warnings are not globally waived: even `empty-data`, `degenerate-axis`, and `marks-clipped`
need a named fixture expectation with a reason and bound. The existing chart warning ratchet
is unchanged. Independent canvas probes reject non-finite geometry, and a 400-label overlap
probe guards against incomplete collision scans. Corpus rows are frozen to catch draw-time
data mutation. The proxy canvas uses the engine's font-sensitive fallback metrics consistently;
the browser subset measures real DOM/canvas output independently. Budget regeneration refuses
increases rather than turning a failing exploratory run into a new allowance.
Row-mode accounting includes browser-deferred rows (kept behind scrolling/windowing), distinct
from omitted rows. Literal value charts account for their value without pretending supplied
but unused rows were rendered or discarded.

To look at a case by hand, open any example in the gallery's editor. **Data** puts the example's
own rows through the same kinds of trouble, under the ids of `stress.fixtures.ts` where one
exists; **Size** has the sizes of the stress matrix and a handle to drag; **Report** holds the
render report, a profile of the data and **Look for better defaults** (at most three render
passes). **Copy spec** always gives exactly what is on the stage. Every id of the shot registry
opens at `#/charts/<id>`, including starters (`starter-bar`) and the dashboard stress layouts
(`dashboard-stress-six-view-sidebar-empty`).
