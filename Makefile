# Hawa Saathi task runner. Functional targets run offline; only bootstrap reaches the network.
UV ?= uv
ifeq ($(OS),Windows_NT)
NPM ?= npm.cmd
NPX ?= npx.cmd
else
NPM ?= npm
NPX ?= npx
endif

.PHONY: bootstrap check lint typecheck test coverage-gates repo-check web-check web-build \
	e2e lighthouse demo bench live-smoke fixtures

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

fixtures:
	$(UV) run python tools/check_repo.py --write-fixtures

demo: web-build
	$(UV) run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1

bench:
	$(UV) run python tools/bench.py

live-smoke:
	$(UV) run python tools/live_smoke.py
