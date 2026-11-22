# Hawa Saathi task runner. Functional targets run offline; only bootstrap reaches the network.
UV ?= uv

.PHONY: bootstrap check lint typecheck test coverage-gates repo-check demo bench live-smoke

bootstrap:
	$(UV) sync --frozen --all-groups

check: lint typecheck test coverage-gates repo-check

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

repo-check:
	$(UV) run python tools/check_repo.py

demo:
	$(UV) run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1

bench:
	$(UV) run python tools/bench.py

live-smoke:
	$(UV) run python tools/live_smoke.py
