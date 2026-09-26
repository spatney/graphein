# Inter (Latin subset) for headless story checks

`check-story-reports.ts` registers these files so canonical story reports are computed
with the same font the gallery loads in the browser (Inter, from Google Fonts), and with
identical metrics on every OS and in CI — system fallback fonts differ between Windows,
macOS and Linux and would otherwise change text fitting and collision results.

- Source: Google Fonts static instances of Inter v20 (weights 400, 500, 600, 700).
- Subset with fontTools to Latin, Latin-1, Latin Extended-A, general punctuation, €, ™,
  arrows, minus/comparison operators, geometric shapes, ✓ and ✕.
- License: SIL Open Font License 1.1 — see `OFL.txt`.

Regenerate (requires Python with fontTools):

```sh
python -m fontTools.subset inter-400.ttf --output-file=Inter-400.ttf \
  --unicodes=U+0020-007E,U+00A0-00FF,U+0100-017F,U+2010-2027,U+2030-203A,U+20AC,U+2122,U+2190-2195,U+21E7,U+2212,U+2248,U+2260,U+2264-2265,U+25A0-25FF,U+2713,U+2715 \
  --layout-features=kern,liga,calt,tnum
```
