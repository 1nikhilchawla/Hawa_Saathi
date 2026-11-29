# Hawa Saathi task runner. Functional targets run offline; only bootstrap reaches the network.
UV ?= uv
# `make demo` binds here; a host such as Render sets DEMO_HOST=0.0.0.0 and its own PORT.
DEMO_HOST ?= 127.0.0.1
PORT ?= 8000
ifeq ($(OS),Windows_NT)
NPM ?= npm.cmd
NPX ?= npx.cmd
else
NPM ?= npm
NPX ?= npx
endif

.PHONY: bootstrap check lint typecheck test coverage-gates repo-check web-check web-build \
	e2e lighthouse demo bench bench-doc live-smoke ai-live-check fixtures readme-stats

bootstrap:
	$(UV) sync --frozen --all-groups
	cd web && $(NPM) ci

check: lint typecheck test coverage-gates repo-check web-check

lint:
	$(UV) run ruff check .
	$(UV) run ruff format --check .

typecheck:
	$(UV) run mypy --strict app

test:
	$(UV) run python tools/check_archive.py
	$(UV) run pytest --cov=app --cov-report=term

coverage-gates:
	$(UV) run coverage report --include=app/calculators/* --fail-under=80
	$(UV) run coverage report --include=app/safety/* --fail-under=80
	$(UV) run coverage report --include=app/llm/* --fail-under=80
	$(UV) run coverage report --include=app/api/* --fail-under=80

repo-check:
	$(UV) run python tools/check_repo.py --require-complete

web-check: web-build
	cd web && $(NPM) run typecheck
	cd web && $(NPM) run lint
	cd web && $(NPM) run format:check
	cd web && $(NPM) test
	cd web && $(NPM) run size
	cd web && $(NPM) run contrast

web-build:
	cd web && $(NPM) run build

e2e: web-build
	cd web && $(NPX) playwright test

lighthouse: web-build
	cd web && $(NPX) --yes @lhci/cli@0.15.1 autorun

# V-1: user flow over the example household (app must be running on BASE, e.g. `make demo`).
lighthouse-flow: web-build
	cd web && $(NPX) --yes -p lighthouse@12.8.2 -p puppeteer-core@24.43.1 -c "node scripts/lighthouse-flow.mjs"

fixtures:
	$(UV) run python tools/check_repo.py --write-fixtures

# DOC-02: rewrite the README stats block from the collected test and risk-map counts.
readme-stats:
	$(UV) run python tools/check_repo.py --write-readme-stats

# Serves the built app; builds web/dist first only when it is missing (a deploy image ships it
# prebuilt and has no Node). After editing web/src, run `make web-build` before `make demo`.
demo: web/dist/index.html
	$(UV) run uvicorn app.main:app --host $(DEMO_HOST) --port $(PORT) --workers 1 --no-server-header

web/dist/index.html:
	cd web && $(NPM) run build

bench:
	$(UV) run python tools/bench.py

bench-doc:
	$(UV) run python tools/bench.py --write-readme

live-smoke:
	$(UV) run python tools/live_smoke.py

# ALIGN-04: one paid provider call per AI task (docs/AI_LIVE_CHECK.md). Opt-in, never run in CI:
# `make ai-live-check ARGS=--yes-paid-calls`; without that flag the script refuses to run.
ai-live-check:
	$(UV) run python tools/ai_live_check.py $(ARGS)
