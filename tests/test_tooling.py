"""Tooling: the portal importer (T01–T03), the OpenAQ backfill (T04–T06) and the E02 build
quality checks that can run offline (benchmark statistics, CI gates, budgets)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from app.config import ROOT, load_json
from tools.bench import measure, percentile
from tools.import_portal import Imported, import_portal
from tools.openaq_backfill import BackfillError, Recorder, backfill

RAW = ROOT / "data/raw/delhi-pm25-2026-11-12.csv"
PROVENANCE = load_json("provenance.json")


def _import(station: str, raw: bytes | None = None) -> Imported:
    return import_portal(
        RAW.read_bytes() if raw is None else raw,
        raw_path="data/raw/delhi-pm25-2026-11-12.csv",
        station=station,
        source_id="obs.av.nov",
        source_url="https://airquality.aqmsat.com/downloads",
        retrieved_on="2026-11-22",
    )


# ---------------------------------------------------------------- T01–T03 portal importer


def test_t01_portal_import_reproduces_the_shipped_archive_byte_for_byte() -> None:
    result = _import("Anand Vihar, Delhi - DPCC")
    shipped = (ROOT / "data/archive/anand-vihar-pm25-2026-11-12.csv").read_bytes()
    assert result.extract == shipped
    derived = result.manifest["derived"]
    raw = result.manifest["raw"]
    assert derived["sha256"] == PROVENANCE["derived"]["sha256"]  # type: ignore[index]
    assert raw["sha256"] == PROVENANCE["raw"]["sha256"]  # type: ignore[index]
    assert result.manifest["slots"] == 24
    assert result.manifest["reported"] == 23
    assert result.manifest["missing"] == PROVENANCE["missing"]


def test_t02_another_station_keeps_every_published_cell_and_every_gap() -> None:
    station = "Dwarka-Sector 8, Delhi - DPCC"
    result = _import(station)
    rows = result.extract.decode("utf-8").splitlines()[1:]
    assert len(rows) == result.manifest["slots"] == 24
    blanks = [r for r in rows if ",missing," in r]
    assert len(blanks) == len(result.manifest["missing"])  # type: ignore[arg-type]
    assert all(station in r for r in rows)


def test_t03_portal_import_refuses_unknown_units_stations_and_broken_sequences() -> None:
    raw = RAW.read_bytes()
    with pytest.raises(ValueError, match="units"):
        _import("Anand Vihar, Delhi - DPCC", raw.replace("µg/m³".encode(), b"ppb", 1))
    with pytest.raises(ValueError, match="exactly one column"):
        _import("Nowhere, Delhi - DPCC")
    text = raw.decode("utf-8-sig").splitlines()
    gap = "\n".join([*text[:5], *text[6:]]).encode("utf-8")
    with pytest.raises(ValueError, match="sequence"):
        _import("Anand Vihar, Delhi - DPCC", gap)


# ---------------------------------------------------------------- T04–T06 OpenAQ backfill

KEY = "openaq-secret-sentinel-1234"
NOW = datetime(2026, 11, 20, tzinfo=UTC)


def _hour(start: datetime, value: float, *, flagged: bool = False) -> dict[str, object]:
    end = start + timedelta(hours=1)
    return {
        "value": value,
        "parameter": {"name": "pm25", "units": "µg/m³"},
        "period": {
            "datetimeFrom": {"utc": start.isoformat().replace("+00:00", "Z")},
            "datetimeTo": {"utc": end.isoformat().replace("+00:00", "Z")},
        },
        "coverage": {"percentComplete": 100},
        "flagInfo": {"hasFlags": flagged},
    }


class OpenAQ:
    """Mock OpenAQ: one PM2.5 and one PM10 sensor; 22 of 24 hours, one of them flagged."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert request.headers["X-API-Key"] == KEY
        if "/locations/" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"id": 11, "parameter": {"name": "pm25", "units": "µg/m³"}},
                        {"id": 12, "parameter": {"name": "pm10", "units": "µg/m³"}},
                    ]
                },
            )
        first = datetime(2026, 11, 11, 18, 30, tzinfo=UTC)  # 00:00 IST on 12 Nov
        rows = [
            _hour(first + timedelta(hours=i), 100 + i, flagged=i == 7)
            for i in range(24)
            if i not in (3, 11)
        ]
        return httpx.Response(200, json={"results": rows})


def test_t04_backfill_without_a_key_fetches_nothing(tmp_path: Path) -> None:
    mock = OpenAQ()
    with (
        httpx.Client(transport=httpx.MockTransport(mock)) as client,
        pytest.raises(BackfillError),
    ):
        backfill(235, date(2026, 11, 12), date(2026, 11, 13), key="", out=tmp_path, client=client)
    assert mock.requests == []


def test_t05_backfill_keeps_raw_bytes_hashes_and_gaps_and_never_writes_the_key(
    tmp_path: Path,
) -> None:
    mock = OpenAQ()
    with httpx.Client(transport=httpx.MockTransport(mock)) as client:
        manifest = backfill(
            235,
            date(2026, 11, 12),
            date(2026, 11, 13),
            key=KEY,
            out=tmp_path,
            client=client,
            now=lambda: NOW,
        )
    for raw in manifest["raw"]:  # type: ignore[attr-defined]
        data = (tmp_path / raw["path"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == raw["sha256"]
        assert len(data) == raw["bytes"]
    (extract,) = manifest["extracts"]  # type: ignore[misc]
    assert extract["sensor_id"] == 11
    assert extract["slots"] == 24
    assert extract["statuses"] == {"reported": 21, "suspect": 1, "missing": 2}
    assert [m[0] for m in extract["missing"]] == [
        "2026-11-12T03:00:00+05:30",
        "2026-11-12T11:00:00+05:30",
    ]
    rows = (tmp_path / extract["path"]).read_text(encoding="utf-8").splitlines()
    assert len(rows) == 25
    assert rows[4].split(",")[4:7] == ["", "µg/m³", "missing"]
    for path in tmp_path.iterdir():
        assert KEY not in path.read_text(encoding="utf-8")
    assert json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8")) == manifest


def test_t06_backfill_refuses_hosts_outside_the_allowlist(tmp_path: Path) -> None:
    with httpx.Client(transport=httpx.MockTransport(OpenAQ())) as client:
        recorder = Recorder(client, KEY, tmp_path)
        with pytest.raises(BackfillError, match="host not allowed"):
            recorder.get("https://evil.example/v3/sensors", "x.json")
        with pytest.raises(BackfillError, match="host not allowed"):
            recorder.get("http://api.openaq.org/v3/sensors", "x.json")
    assert list(tmp_path.iterdir()) == []


# ---------------------------------------------------------------- E02 build quality


def test_e02_benchmark_reports_nearest_rank_percentiles_and_aborts_on_errors() -> None:
    samples = [float(v) for v in range(1, 21)]
    assert percentile(samples, 0.5) == 11.0
    assert percentile(samples, 0.95) == 19.0

    async def ok(_i: int) -> httpx.Response:
        return httpx.Response(200)

    async def failing(_i: int) -> httpx.Response:
        return httpx.Response(503)

    assert len(asyncio.run(measure(3, ok, lambda: None))) == 3
    with pytest.raises(RuntimeError, match="503"):
        asyncio.run(measure(3, failing, lambda: None))


def test_e02_ci_runs_every_gate_and_the_budgets_hold_their_limits() -> None:
    workflow = (ROOT / ".github/workflows/check.yml").read_text(encoding="utf-8")
    for step in (
        "ruff check",
        "mypy --strict app",
        "pytest --cov=app",
        '--include="app/calculators/*" --fail-under=80',
        '--include="app/safety/*" --fail-under=80',
        "check_repo.py --require-complete",
        "tools/bench.py",
        "npm audit",
        "npm test",
        "playwright test",
        "lhci/cli",
    ):
        assert step in workflow, step
    lighthouse = (ROOT / "web/lighthouserc.cjs").read_text(encoding="utf-8")
    assert re.search(r"'categories:accessibility': \['error', \{ minScore: 0\.95", lighthouse)
    budget = (ROOT / "web/scripts/bundle-size.mjs").read_text(encoding="utf-8")
    match = re.search(r"BUDGET_KIB = (\d+);", budget)
    assert match is not None
    assert int(match.group(1)) <= 200
