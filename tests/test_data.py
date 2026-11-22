"""Data contract tests: archive provenance (D01), time conventions (R08), index rules (R04, R05)."""

from __future__ import annotations

import hashlib
import importlib.util
import json
from datetime import timedelta
from decimal import Decimal
from pathlib import Path

import pytest

from app.adapters.archive import (
    ARCHIVE_PATH,
    ArchiveError,
    IneligibleIndexError,
    concentration_only,
    naqi_category,
    parse_archive,
)
from app.config import ROOT, load_registry, registry
from tests.conftest import ist

RAW_SHA = "748c823ea5b3469a300379694d292eeee87819fc91aa300550aa10d1756d1c4f"
EXTRACT_SHA = "cc5c5ca74ab1c958106d50cbadb89804509edb712c765260126f937e8c82734f"
# Independent oracle, typed from the build brief (hours ending 01:00 .. 00:00).
ORACLE = [
    "215.75",
    "227.25",
    "247",
    "288",
    "302.75",
    "243.5",
    "230",
    "232.25",
    "239",
    "225.5",
    "212.5",
    None,
    "188",
    "193.5",
    "211",
    "219.5",
    "238.75",
    "252",
    "276.25",
    "313.25",
    "336",
    "324",
    "339.25",
    "356",
]


def _sha(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_d01_raw_and_extract_hashes_match_provenance() -> None:
    provenance = json.loads((ROOT / "data/provenance.json").read_text(encoding="utf-8"))
    assert _sha(ROOT / provenance["raw"]["path"]) == RAW_SHA == provenance["raw"]["sha256"]
    assert _sha(ARCHIVE_PATH) == EXTRACT_SHA == provenance["derived"]["sha256"]


def test_d01_tool_rebuilds_extract_from_raw_bytes() -> None:
    spec = importlib.util.spec_from_file_location("check_archive", ROOT / "tools/check_archive.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    generated, values = module.build_extract()
    assert generated == ARCHIVE_PATH.read_bytes()
    assert len(values) == 23


def test_d01_archive_has_24_rows_23_values_one_missing(archive) -> None:
    assert len(archive) == 24
    reported = [h for h in archive if h.value is not None]
    missing = [h for h in archive if h.quality == "missing"]
    assert len(reported) == 23
    assert [(h.start, h.end) for h in missing] == [(ist("11:00"), ist("12:00"))]
    assert {h.evidence_kind for h in archive} == {"archived observation"}


def test_d01_values_match_independent_oracle(archive) -> None:
    observed = [None if h.value is None else h.value for h in archive]
    assert observed == [None if v is None else Decimal(v) for v in ORACLE]


def test_r08_hour_ending_labels_become_half_open_ist_intervals(archive) -> None:
    assert archive[0].start == ist("00:00")
    assert archive[0].end == ist("01:00")
    assert archive[-1].end == ist("00:00", day=13)
    assert all(h.end - h.start == timedelta(hours=1) for h in archive)
    assert all(h.start.utcoffset() == timedelta(hours=5, minutes=30) for h in archive)
    eight = next(h for h in archive if h.start == ist("08:00"))
    assert eight.value == Decimal("239")


HEADER = (
    "station_name,interval_start_ist,interval_end_ist,pollutant,value,unit,status,evidence_kind,"
    "source_id,source_url,retrieved_on_ist,source_sha256\n"
)


def _row(start: str, end: str, value: str, unit: str = "µg/m³", status: str = "reported") -> str:
    return (
        f'"Anand Vihar, Delhi - DPCC",{start},{end},PM2.5,{value},{unit},{status},'
        "archived observation,obs.av.nov,https://airquality.aqmsat.com/downloads,2026-11-22,x\n"
    )


GOOD_START, GOOD_END = "2026-11-12T00:00:00+05:30", "2026-11-12T01:00:00+05:30"


@pytest.mark.parametrize(
    "row",
    [
        _row(GOOD_START, GOOD_END, "0.2", unit="mg/m³"),
        _row(GOOD_START, GOOD_END, "120", unit="index"),
        _row("2026-11-12T00:00:00", "2026-11-12T01:00:00", "120"),
        _row("2026-11-12T00:00:00+00:00", "2026-11-12T01:00:00+00:00", "120"),
        _row(GOOD_START, "2026-11-12T02:00:00+05:30", "120"),
        _row(GOOD_START, GOOD_END, ""),
        _row(GOOD_START, GOOD_END, "120", status="missing"),
        _row(GOOD_START, GOOD_END, "-1"),
        _row(GOOD_START, GOOD_END, "NaN"),
        _row(GOOD_START, GOOD_END, "Infinity"),
    ],
)
def test_r08_contract_violations_are_rejected(row: str) -> None:
    with pytest.raises(ArchiveError):
        parse_archive(HEADER + row)


def test_r08_duplicate_start_is_rejected() -> None:
    with pytest.raises(ArchiveError):
        parse_archive(HEADER + _row(GOOD_START, GOOD_END, "1") + _row(GOOD_START, GOOD_END, "2"))


def test_published_zero_is_flagged_not_missing() -> None:
    (hour,) = parse_archive(HEADER + _row(GOOD_START, GOOD_END, "0"))
    assert hour.value == Decimal("0")
    assert hour.quality == "suspect"


def test_r02_empty_cell_stays_a_gap_never_zero(archive) -> None:
    gap = next(h for h in archive if h.quality == "missing")
    assert gap.value is None


def test_r04_us_aqi_cannot_take_an_indian_category() -> None:
    bands = registry().bands("naqi_bands")
    with pytest.raises(IneligibleIndexError):
        naqi_category(150, "us_aqi", bands)
    assert naqi_category(382, "naqi_india", bands) == "Very Poor"
    assert naqi_category(204, "naqi_india", bands) == "Poor"


def test_r05_single_pm_hour_is_concentration_only(archive) -> None:
    described = concentration_only(archive[12])
    assert described == {
        "value": "188",
        "unit": "µg/m³",
        "kind": "hourly PM2.5 mass concentration",
        "index": None,
    }
    with pytest.raises(IneligibleIndexError):
        naqi_category(188, "pm25_concentration", registry().bands("naqi_bands"))


def test_registry_rejects_null_range_with_a_kind(tmp_path: Path) -> None:
    bad = {
        "version": "t",
        "entries": [
            {
                "name": "x",
                "value": "1",
                "unit": "u",
                "range": None,
                "range_kind": "design",
                "source_id": "contract.build",
                "year": 2026,
                "applies_to": "t",
                "locator": None,
            }
        ],
    }
    path = tmp_path / "c.json"
    path.write_text(json.dumps(bad), encoding="utf-8")
    with pytest.raises(ValueError, match="not supplied"):
        load_registry(path)


def test_registry_values_are_exact_decimals() -> None:
    reg = registry()
    assert reg.dec("car_bsvi_diesel_pm") == Decimal("0.00344")
    assert reg.entry("tsf_baseline_pm").range == (Decimal("3.7"), Decimal("12.5"))
    assert reg.int("window_minutes") == 30
