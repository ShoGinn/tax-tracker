# Copilot repository instructions

Follow the complete workflow in the root `AGENTS.md`. Treat current code, tests, `pyproject.toml`, `justfile`, `frontend/package.json`, and `.github/workflows/ci.yml` as authoritative.

Tax Tracker is a browser-based federal tax calculator and W-4 planner. Its React/TypeScript SPA calculates on the device and stores personal records in IndexedDB through Dexie. Cloudflare serves the built SPA with route fallback. Python supports standalone reference calculations and tax-data tools. Keep financial records on the device and use synthetic test records.

Use `uv` with the committed `uv.lock`, Node.js 26, and pnpm 11 with `frontend/pnpm-lock.yaml`. Bootstrap from the repository root with:

```bash
uv sync --locked --dev
pnpm --dir frontend install --frozen-lockfile
```

Use focused tests while iterating. Before completing a code change, run the relevant checks and normally `just check`; use `just ci` for broader or high-risk changes. Backend pytest configuration enforces 80% overall coverage, while `just test-services` enforces 90% coverage across calculation services. Frontend behavior changes require Vitest/React Testing Library tests and `just frontend-check`. Run `uv run pre-commit run --all-files` for repository configuration, workflow, or documentation changes.

Treat tax calculations, W-4 logic, projections, and files under `src/taxtracker/data/` as high risk. Tax logic or constants must cite an authoritative IRS or SSA source and include independently verifiable tests. Never weaken known-correct tax assertions to accommodate an implementation. Keep all examples and fixtures synthetic and free of personally identifiable information.

CI runs Playwright against the built app in local Wrangler, scans dependencies, and cross-checks tax data against PSLmodels. Report which checks actually ran. Update dependencies, lockfiles, and snapshots only when the task requires it.

Keep changes focused, update user or contributor documentation when behavior or workflows change, preserve unrelated work, and do not commit or push unless explicitly requested.
