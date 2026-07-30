# Visual regression tests

The Playwright spec compares every gallery shot id exposed by `window.__grapheinShotIds`
in both light and dark themes. Baselines live in `__shots__/<id>__<theme>.png`, matching the
convention the existing marketing capture scripts already use.

`.gitignore` deliberately tracks **only** `*__light.png` and `*__dark.png` under `__shots__/`.
Those 104 files are the CI contract and must be committed; everything else in that directory
(marketing montages, animation frames) is regenerable scratch and stays ignored.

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
`test:update`):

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

## Local iteration

`npm run test:visual` (or `npm test --workspace @graphein/visual`) starts the gallery dev
server automatically and is fine for checking that a change renders. Snapshots produced this
way are **not** canonical — never commit them.
