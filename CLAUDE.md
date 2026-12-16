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
- When changes must land in order, **stack** the PRs: base each PR on the
  branch of the one it depends on, and say so at the top of its description.
  After the lower PR is squash-merged, rebase the next one onto `main`
  (`git rebase --onto main <old-base-branch>`), retarget its base to `main`
  and push with `--force-with-lease`.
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
- Every state entering the app goes through `src/state-sanitize.js`. Never
  take a MIME type or file name from an imported file.

## Testing policy

- Test real functionality: what a person using the app relies on, and the
  invariants of the physics, state and files. Don't test incidental details
  such as draw counts, animation frame counts or pixel positions of labels.
- A check that only guards a scenario that Playwright's speed can produce, and
  a person driving the UI can't, is deleted once the bug it found is fixed.
- No flaky checks and no non-blocking checks: a check either gates CI reliably
  or it goes.
- Tests must wait on real conditions (for example
  `workspace.flushDraft()`), never on fixed sleeps. CI runs software WebGL and
  is slower than a local machine.
