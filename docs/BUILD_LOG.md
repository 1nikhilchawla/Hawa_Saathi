# Build log

Times are wall-clock IST on 2026-11-22, measured with `Get-Date` on the build machine.

## P1 · Setup (≈ 18:30–18:56, ~0.4 h)

**Built**
- uv project (Python 3.12.14 via uv, `uv.lock`), ruff (google docstrings), mypy strict, pytest config.
- `config/constants.json` registry (47 entries) with a typed read-only view in `app/config.py`.
- `data/sources.json` (19 sources), `data/stations.json` (Anand Vihar DPCC + one unmapped locality),
  `data/demo.json` (simulated inputs only, no outputs).
- `app/models.py` strict Pydantic records (decimals as strings, aware datetimes).
- `app/adapters/archive.py` CSV contract loader; NAQI eligibility guard.
- `tools/check_repo.py` (docstrings, JSDoc, source IDs, risk map, work markers).
- Makefile (`bootstrap`, `check`, `demo`, `bench`, `live-smoke`), `.env.example`, MIT licence.

**Tests:** `pytest` 22 passed, 0 failed, 0 skipped. `python tools/check_archive.py` exit 0.
`ruff check`, `ruff format --check`, `mypy --strict app` clean. `check_repo.py` 0 problems.

**Open issues**
- The kit ships the spec as `Hawa-Saathi-v2.md`; copied verbatim to `docs/SPEC.md`. It has no v2.1
  override banner; the build prompt wins where they differ (e.g. `car_bsvi_diesel_pm`, model ID).
- Kit `tools/check_archive.py` prints the 08:00 vs 14:00 errand line but does not verify the
  12:00 best-window ranking (25.5). Left unmodified as a kit file; the ranking oracle lives in C05.
- Python 3.12 on Windows has no IANA zone database, so `tzdata` is a runtime dependency.
- Station coordinates in `data/stations.json` are a build-time reference, not yet compared with
  the OpenAQ record (no `OPENAQ_API_KEY` on this machine).
- Coverage gates for `app/calculators` and `app/safety` have no modules yet (P2/P3).
