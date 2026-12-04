# AGENTS.md

Repo-specific guidance for AI agents and contributors working on Akkivo.

## What this is

A local-first, fully client-side PDF editor (no backend). Imported PDFs stay in the
browser; edits are modeled as overlay operations and only written into PDF bytes on export.

## Product language

- Use Akkivo-owned language in code, tests, documentation, comments, and filenames.
- Describe behavior directly instead of framing features against another product.
- Preserve exact dependency identifiers and legally required third-party attribution.

## Stack & commands

- React 18 + Vite + TypeScript (strict). Package manager: **bun only** (Node 20+). Never
  add `package-lock.json`/`yarn.lock`/`pnpm-lock.yaml` — a single `bun.lock` is the source
  of truth.
- Install: `bun install` (use `bun install --frozen-lockfile --ignore-scripts` in CI).
- Quality gates (all must pass before merge/deploy):
  - `bun run typecheck` — `tsc -b`, exit 0
  - `bun run lint` — ESLint flat config, exit 0
  - `bun run test` — Vitest unit suite
  - `bun run build` — `tsc -b && vite build`
  - `bun run e2e` — Playwright (needs a Chromium install)
- `bun run bench` — hot-path benchmarks (`bench/`), each next to the frozen original it replaced.
- Real-browser smoke test (not a merge gate): `bun run smoke` boots the dev server and
  drives a headless Chromium via [agent-browser](https://agent-browser.dev) to upload the
  committed `pdf/sample-invoice.pdf` fixture and assert the editor renders it. Screenshots
  are written to `artifacts/smoke/`. Point it at a specific Chromium with
  `AGENT_BROWSER_EXECUTABLE_PATH`, or pass another file: `scripts/smoke-test.sh path/to.pdf`.

## Commit attribution

- Commits carry only the repo owner's authorship. A tracked `commit-msg` hook in
  `.githooks/` strips any trailing co-author / assistant-session trailer lines from every
  commit message, whoever (or whatever) wrote them.
- `bun install` runs a `postinstall` that points `core.hooksPath` at `.githooks/`, so the
  hook self-activates on a fresh clone. To enable it by hand: `git config core.hooksPath .githooks`.
- Set your own `git config user.name` / `user.email` so commits land under your identity.
- `.mailmap` coalesces the owner's emails (GitHub personal, Grafana work) onto one canonical
  author, so `git log --use-mailmap` / `git shortlog` show a single contributor regardless of
  which email a commit used.

## Architecture / layer map

- `src/engine/` — PDF loading, page sizing, text extraction, writing/export, font
  resolution. The boundary that hides `pdf-lib` and PDF.js. UI must not reach past it.
- `src/state/` — `editModel.ts` reducer: operations, selection, undo/redo. The reducer's
  `default` branch is exhaustive (`never`) — adding an `EditAction` variant must be handled.
- `src/editor/` — operation factories, page operations, selection behavior, tool registry.
- `src/components/` — workbench UI (tool hub, ribbon, canvas, rail, inspector, status bar,
  inline toolbar).
- `src/utils/` — shared helpers (`coordinates`, `download`, `url`, `fileValidation`, `ids`,
  `storage`).
- `src/styles/` — `tokens.css` + `app.css` + `studio.css` design system (Playfair Display, Geist; the
  root `tokens.css` overrides `src/styles/tokens.css`). Delete CSS together with the markup it styles.

## Conventions & invariants

- The operation set (`EditOperation` union in `src/types/editor.ts`) is dispatched in
  lockstep across the factory, overlay renderer, PDF writer, and inspector. Adding an
  operation type means touching all four.
- Security (enforced; keep it that way):
  - Link URLs go through `sanitizeUrl` (`src/utils/url.ts`) at create, edit, and export.
    Only `http`/`https`/`mailto` survive; `javascript:`/`data:` are rejected.
  - Imported files are validated by size + magic bytes (`src/utils/fileValidation.ts`)
    before parsing.
  - CSV/XLSX cells starting with `= + - @` are formula-neutralized in `exportPipeline.ts`.
  - `<img>` overlays only render `data:image/(png|jpeg)` sources.
- PDF.js documents opened in `pdfEngine` are destroyed in a `finally` block.
- Reading order goes through `sortInReadingOrder` (`src/utils/textRunGrouping.ts`). Never sort text with
  a pairwise "within N pt" comparator: it is not transitive.
- `collapseSupersededPaintRuns` runs once, at extraction. It is not idempotent, so consumers
  (`groupEditableTextRuns`, Find, exports) take its output as is.
- Page insert/delete renumber every page reference, including internal link targets
  (`src/editor/pageOperations.ts`).
- The reducer's `commit` returns the state unchanged when nothing changed, so no undo step is empty.
- The editor route, PDF engine (pdf-lib, fontkit, PDF.js) and pricing pages load lazily; keep heavy
  imports out of `App.tsx`, `LandingRoute` and `useEditorController`'s static imports. Stylesheets stay
  imported from `main.tsx`: a route-level CSS import moves that file after `app.css` in the cascade.
- Before merging a UI, CSS or bundling change, compare builds screen by screen with
  `scripts/compare-builds.ts` (usage in its header): every checkpoint should match `main` except
  where a change is intended.

## Tests

- Vitest runs two projects: `*.test.ts` in Node, `*.test.tsx` in jsdom. A `.test.ts` file that needs
  the DOM goes in `DOM_TESTS` in `vitest.config.ts`.
- `tests/properties/` holds the fast-check suites:
  - `regressions.*.property.test.ts(x)`: one property per bug ever fixed. Name the bug and its fix
    commit in the `describe`, and add it to `docs/property-tests.md`. A new bug fix adds its property.
  - `invariants.property.test.ts`: the rules in `docs/invariants.md`. Keep the two in step.
  - `equivalence.property.test.ts`: an optimised function must equal the frozen original kept in
    `tests/properties/reference/`. Keep a reference copy when you optimise a hot path.
- `tests/e2e/properties.spec.ts` runs the properties that need real layout in Chromium.
- `tests/proofs/` machine-checks arithmetic invariants with Z3 (`z3-solver`): each function is written
  in SMT next to its claim, and a property test compares every transcription with the TypeScript
  function. Change the transcription when you change the function. Keep float64 searches small: Z3's
  answer and run time vary between runs.
- Coverage must stay at 100% from the example tests alone (`bun run test:coverage:examples`); don't
  rely on random property inputs for it.

## Static assets / deploy

- PDF.js `cmaps`, `standard_fonts`, and `wasm` are copied to `dist/pdfjs/` by
  `vite-plugin-static-copy` and referenced as root-absolute `/pdfjs/*` URLs. A root-domain
  Vercel deploy serves them correctly; a subpath deploy would require a `base` change.
- `vercel.json` defines build/output, the CSP (must keep `worker-src 'self' blob:` and
  `script-src 'wasm-unsafe-eval'` for PDF.js), and `/pdfjs/*` caching.
- No runtime environment variables are required. The only optional one is
  `PLAYWRIGHT_CHROME_EXECUTABLE_PATH` for e2e.
