set shell := ["bash", "-eu", "-o", "pipefail", "-c"]

# Show all available recipes.
default:
    @just --list

# Install project and dev dependencies, then install pre-commit hooks.
install:
    uv sync --dev
    uv run pre-commit install --hook-type pre-commit --hook-type pre-push

# Install pre-commit hooks only (run after cloning if hooks are missing).
hooks:
    uv run pre-commit install --hook-type pre-commit --hook-type pre-push

# Upgrade lockfile to latest compatible versions.
update-lock:
    uv lock --upgrade

# Frontend workflows (pnpm + Oxc).
frontend-install:
    cd frontend && pnpm install --frozen-lockfile

frontend-dev:
    cd frontend && pnpm dev

frontend-build:
    cd frontend && pnpm build

frontend-test:
    cd frontend && pnpm test

frontend-test-e2e:
    cd frontend && pnpm test:e2e

frontend-typecheck:
    cd frontend && pnpm typecheck

frontend-lint:
    cd frontend && pnpm lint

frontend-lint-fix:
    cd frontend && pnpm lint:fix

frontend-format:
    cd frontend && pnpm format:fix

frontend-check:
    cd frontend && pnpm format && pnpm lint && pnpm typecheck && pnpm test && pnpm build

# Verify the shipped tax tables.
test:
    uv run pytest

test-file file:
    uv run pytest {{file}}

test-name file pattern:
    uv run pytest {{file}} -k {{pattern}}

# Linting and formatting.
lint:
    uv run ruff check tests/ scripts/

lint-fix:
    uv run ruff check --fix tests/ scripts/

format:
    uv run ruff format tests/ scripts/

format-check:
    uv run ruff format --check tests/ scripts/

# Static type checking.
typecheck:
    uv run ty check

# Dependency vulnerability scan.
security:
    uvx uv-secure

# Refresh local PSLmodels validation data.
psl-snapshot:
    uv run python scripts/fetch_pslmodels_data.py snapshot

# Generate draft tax data for a target year.
psl-draft year:
    uv run python scripts/fetch_pslmodels_data.py draft --year {{year}}

# Focused PSLmodels cross-validation test.
test-psl:
    uv run pytest tests/unit/test_pslmodels_cross_check.py -v

# CI-style local gates.
check: format-check lint typecheck test frontend-check

ci: lint typecheck test frontend-check

# Remove common local caches and coverage outputs.
clean:
    rm -rf .pytest_cache .ruff_cache .mypy_cache htmlcov .coverage

# Serve the production browser build using Cloudflare's local runtime.
app: frontend-build
    cd frontend && pnpm preview
