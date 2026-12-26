# Repository Agent Guide

Use this file as the primary guide for automated work in this repository. Trust it before doing broad searches. If an instruction conflicts with executable configuration or current code, follow the configuration or code and update this guide when appropriate.

## Product and boundaries

Tax Tracker is a browser-based federal tax calculator and W-4 planner. The React SPA stores household records and settings locally in IndexedDB through Dexie. Its TypeScript calculation functions take explicit inputs and bundled tax data. Cloudflare serves the static build. The supported scope is common federal wage and pension workflows.

Use synthetic data in tests, code, logs, issues, and documentation. Keep financial records on the device and avoid accounts or server-side storage without a product decision.

## Toolchain and bootstrap

- Python 3.14 (`.python-version`), managed with `uv` for the Pydantic reference calculations and tax-data tools.
- Node.js 26 (`.nvmrc`) and pnpm 11; React 19, TypeScript, and Vite.
- Backend quality tools: Ruff, `ty`, pytest, and pre-commit.
- Frontend quality tools: Oxc (`oxlint`/`oxfmt`), TypeScript, Vitest, React Testing Library, and Playwright.
- `justfile` is the canonical command catalog. Run `just --list` for recipes. Direct `uv` and `pnpm` equivalents are valid when `just` is unavailable.

From the repository root, install locked dependencies without changing lockfiles:

```bash
uv sync --locked --dev
pnpm --dir frontend install --frozen-lockfile
```

Do not upgrade dependencies or regenerate `uv.lock` or `frontend/pnpm-lock.yaml` unless the task requires it.

## Design boundaries

- `frontend/src/lib/calculations/` owns pure calculation rules, bundled tax data, and period calculations. Supply the tax year and any date that affects projections. Keep money precise through intermediate calculations and round at documented boundaries.
- `frontend/src/lib/storage/` owns the Dexie schema, validation, CSV import, and backup transactions. Invalid restores must leave existing records intact.
- `frontend/src/lib/api/client.ts` joins local storage and calculation results for the React pages. Financial inputs must stay in the browser. The static hosting configuration lives in `frontend/wrangler.jsonc`.
- `src/taxtracker/data/` holds the shared IRS and SSA bracket and payroll data. The legacy Python code and tests are retained as data and calculation references. Verify tax changes with independent expected values rather than treating legacy output as authoritative.

## Run and validate

Start the browser app with `just frontend-dev`. Use `just app` for the built SPA in the Cloudflare local runtime. Python commands in the Justfile support reference and data verification.

- `just frontend-check` runs formatting verification, lint, types, Vitest, and the frontend build.
- Install test Chromium with `pnpm --dir frontend exec playwright install chromium`, then run `just frontend-test-e2e` against the built app. Verify normal workflows, direct navigation, and no financial requests.
- `just check` and `just ci` also run Python reference checks. Run `just test-services` when changing Python calculation code. Run pre-commit for configuration, workflow, or documentation changes.
- Changes to shared tax data run the browser gate and the independent source gate. Every shipped year must be covered by the expected independent comparison.

## Correctness rules

- Tax math and tax-data changes are high risk. Cite the exact authoritative IRS or SSA source, cross-check values, and add tests with independently known-correct outcomes. See `docs/irs_data_sources.md` and `docs/annual_tax_data_update.md`.
- Preserve calculation ordering: taxable income and deductions feed federal tax; supported credits reduce federal tax; FICA applies to eligible W-2 wages, not pension income.
- Never weaken or rewrite IRS-validated assertions merely to make tests pass. Fix the implementation or establish that the expected value is wrong from an authoritative source.
- Behavior changes require focused tests. Exercise the frontend through Vitest/React Testing Library and Playwright as appropriate. Use independent calculation fixtures and test failure cases at their owning boundaries.
- Keep local calculation input and output types aligned with their consumers. Preserve browser-only persistence and SPA fallback behavior.
- Update `README.md` or relevant `docs/` files when behavior, supported features, setup, APIs, architecture, tax data, or contributor workflow changes.
- Keep changes focused and preserve unrelated user work. Do not commit or push unless explicitly asked. When asked to commit, use conventional prefixes such as `feat:`, `fix:`, `docs:`, `test:`, `refactor:`, or `chore:`.
