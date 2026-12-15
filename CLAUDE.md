# CLAUDE.md

Reciprocal studio: a WebGL2 browser tool for diffraction art. `README.md`
covers the architecture, state schema and how to add a module; the artistic
plan and the original build spec are in `docs/`.

## Git workflow

- Work on a topic branch, never on `main`. Branches by Claude are named
  `claude/<topic>`.
- Keep branches **rebased** on `main`. When `main` moves, rebase and push with
  `--force-with-lease`. Never merge `main` into a branch.
- PRs are **squash-merged**, so the PR title and description become the commit
  message on `main`. Write them as a good commit message: what changed and why,
  plus how it was tested.
- One topic per PR. Don't mix unrelated changes.
- The repository owner merges. Don't merge PRs yourself.

## Commands

- `npm ci`: install dependencies.
- `npm run build`: bundle everything into one self-contained `dist/index.html`
  (default build, also used for the claude.ai hosted page).
- `npm run build:pages`: the same with a hash-based CSP meta tag, for GitHub
  Pages.
- `npm test`: build, then run the headless test suite (writes `shots/`).
- `npm run build:pages && npm run test:ci`: what CI runs (CSP build, no
  screenshots). Run this before pushing.
- `npm run render -- <sketch.json | bundle.zip | still.png>`: offline
  renderer (PNG frames and MP4).

## Notes

- Playwright is not in `package.json`. Tests use a globally installed
  Playwright; CI installs the version in `PLAYWRIGHT_VERSION` in
  `.github/workflows/pages.yml`. Keep the two in step.
- `dist/`, `shots/` and `tests/results.json` are generated and gitignored.
- Tests must wait on real conditions (for example
  `workspace.flushDraft()`), never on fixed sleeps. CI runs software WebGL and
  is slower than a local machine.
- Every state entering the app goes through `src/state-sanitize.js`. Never
  take a MIME type or file name from an imported file.
