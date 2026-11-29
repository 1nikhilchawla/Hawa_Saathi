"""Data contract tests: archive provenance (D01), time conventions (R08), index rules (R04, R05)."""

from __future__ import annotations

import copy
import hashlib
import importlib.util
import inspect
import json
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import Path

import httpx
import pytest

from app.adapters import fetch_json
from app.adapters.archive import (
    ARCHIVE_PATH,
    ArchiveError,
    IneligibleIndexError,
    concentration_only,
    naqi_category,
    parse_archive,
)
from app.adapters.cpcb import fetch_cpcb_hours, parse_hours
from app.adapters.forecast import (
    Forecast,
    WindowComparison,
    assess_freshness,
    fetch_forecast,
    parse_forecast,
)
from app.adapters.orders import claims_blanket_construction, load_orders, resolve_order
from app.config import ROOT, load_registry, registry
from app.models import OrderEvent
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


# ---------------------------------------------------------------- D02 live contracts

CPCB = json.loads((ROOT / "tests/fixtures/cpcb.json").read_text(encoding="utf-8"))
FORECAST = json.loads((ROOT / "tests/fixtures/forecast.json").read_text(encoding="utf-8"))
NOW = datetime(2026, 11, 22, 9, 10, tzinfo=UTC)


def hour_row(
    end_hour: int,
    value: object,
    *,
    pct: object = 100,
    units: str = "µg/m³",
    start: str | None = None,
    end: str | None = None,
) -> dict:
    row = copy.deepcopy(CPCB["hour_template"])
    row["value"] = value
    row["parameter"]["units"] = units
    row["coverage"]["percentComplete"] = pct
    row["period"]["datetimeFrom"]["utc"] = start or f"2026-11-22T{end_hour - 1:02d}:00:00Z"
    row["period"]["datetimeTo"]["utc"] = end or f"2026-11-22T{end_hour:02d}:00:00Z"
    return row


def hours_body(rows: list[dict]) -> dict:
    return {"meta": CPCB["location"]["meta"], "results": rows}


class Route:
    """Mock transport routing by URL path suffix; the last queued item repeats."""

    def __init__(self, table: dict[str, list]) -> None:
        self.table = table
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        for suffix, queue in self.table.items():
            if request.url.path.endswith(suffix):
                item = queue.pop(0) if len(queue) > 1 else queue[0]
                if isinstance(item, Exception):
                    raise item
                status, body, *headers = item
                return httpx.Response(status, json=body, headers=headers[0] if headers else None)
        return httpx.Response(404, json={})


def openaq(hours: dict[str, list] | None = None, location=None, sensors=None) -> Route:
    table = {
        "/locations/235": [location or (200, CPCB["location"])],
        "/locations/235/sensors": [sensors or (200, CPCB["sensors"])],
    }
    table.update(
        hours
        or {
            "/sensors/1001/hours": [(200, hours_body([hour_row(h, 200 + h) for h in range(2, 10)]))]
        }
    )
    return Route(table)


async def no_sleep(_delay: float) -> None:
    return None


async def live(route: Route, key: str | None = "k"):
    async with httpx.AsyncClient(transport=httpx.MockTransport(route)) as client:

        async def quick(*a, **kw):
            return await fetch_json(*a, **kw, sleep=no_sleep)

        return await fetch_cpcb_hours("anand_vihar", NOW, client=client, api_key=key, fetch=quick)


async def test_d02_openaq_happy_path_labels_cpcb_via_openaq() -> None:
    route = openaq()
    obs = await live(route)
    assert obs.state == "ok"
    assert obs.label == "CPCB via OpenAQ"
    assert obs.sensor_id == 1001
    assert obs.latest.end == datetime(2026, 11, 22, 9, tzinfo=UTC)
    assert obs.latest.value == Decimal("209")
    assert obs.latest.source_id == "obs.live"
    assert route.requests[0].headers["x-api-key"] == "k"
    assert route.requests[-1].url.params["limit"] == "48"


async def test_d02_missing_key_degrades_without_a_request() -> None:
    route = openaq()
    obs = await live(route, key=None)
    assert (obs.state, obs.reason, obs.hours) == ("degraded", "missing_key", ())
    assert route.requests == []


@pytest.mark.parametrize(
    ("field", "value", "reason"),
    [
        ("provider", {"id": 1, "name": "AirNow"}, "provider_mismatch"),
        ("name", "Anand Vihar - IMD", "station_name_mismatch"),
        ("coordinates", {"latitude": 28.70, "longitude": 77.10}, "coordinate_mismatch"),
    ],
)
async def test_d02_unverified_station_degrades(field, value, reason) -> None:
    location = copy.deepcopy(CPCB["location"])
    location["results"][0][field] = value
    obs = await live(openaq(location=(200, location)))
    assert (obs.state, obs.reason) == ("degraded", reason)


def test_d02_partial_coverage_zone_period_and_unit_errors() -> None:
    rows = [
        hour_row(5, 210, pct=75),
        hour_row(6, 211, start="2026-11-22T05:00:00", end="2026-11-22T06:00:00"),
        hour_row(7, 212, start="2026-11-22T05:00:00Z"),
        hour_row(8, 213, units="ppm"),
        hour_row(9, 214),
    ]
    hours = parse_hours(hours_body(rows), NOW)
    assert [(h.end.hour, h.quality) for h in hours] == [(5, "partial"), (9, "reported")]
    assert hours[0].coverage_pct == Decimal("75")


def test_openaq_drops_a_row_with_malformed_coverage() -> None:
    rows = [hour_row(8, 213, pct="abc"), hour_row(9, 214)]
    hours = parse_hours(hours_body(rows), NOW)
    assert [(h.end.hour, h.quality) for h in hours] == [(9, "reported")]


async def test_d02_429_then_success_retries_once_and_honours_retry_after() -> None:
    delays: list[float] = []

    async def record(delay: float) -> None:
        delays.append(delay)

    route = Route({"/locations/235": [(429, {}, {"Retry-After": "1"}), (200, CPCB["location"])]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(route)) as client:
        got = await fetch_json(client, "https://api.openaq.org/v3/locations/235", sleep=record)
    assert got.reason is None
    assert got.attempts == 2
    assert delays
    assert delays[0] >= 1


async def test_upstream_retry_timeout_uses_the_remaining_budget() -> None:
    elapsed = 0.0
    timeouts: list[dict[str, float]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        nonlocal elapsed
        timeouts.append(request.extensions["timeout"])
        if len(timeouts) == 1:
            elapsed += 1.5
            return httpx.Response(429, json={}, headers={"Retry-After": "1"})
        return httpx.Response(200, json={})

    async def advance(delay: float) -> None:
        nonlocal elapsed
        elapsed += delay

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        got = await fetch_json(
            client, "https://api.openaq.org/v3/locations/235", sleep=advance, clock=lambda: elapsed
        )
    assert (got.reason, got.attempts) == (None, 2)
    assert max(timeouts[1].values()) <= registry().seconds("upstream_deadline") - elapsed


@pytest.mark.parametrize(
    ("response", "reason"),
    [((429, {}), "rate_limited"), ((500, {}), "outage"), (httpx.ReadTimeout("slow"), "timeout")],
)
async def test_d02_outages_degrade_and_never_return_zeros(response, reason) -> None:
    obs = await live(openaq(location=response))
    assert (obs.state, obs.reason, obs.hours, obs.latest) == ("degraded", reason, (), None)


async def test_d02_conflicting_sensors_are_never_averaged() -> None:
    sensors = copy.deepcopy(CPCB["sensors"])
    sensors["results"][1]["parameter"]["name"] = "pm25"
    route = openaq(
        sensors=(200, sensors),
        hours={
            "/sensors/1001/hours": [(200, hours_body([hour_row(9, 210)]))],
            "/sensors/1002/hours": [(200, hours_body([hour_row(9, 260)]))],
        },
    )
    obs = await live(route)
    assert (obs.state, obs.latest) == ("conflicting_sensors", None)


async def test_d02_only_allowlisted_https_hosts() -> None:
    async with httpx.AsyncClient(transport=httpx.MockTransport(Route({}))) as client:
        assert (await fetch_json(client, "https://evil.example/x")).reason == "host_not_allowed"
        assert (await fetch_json(client, "http://api.openaq.org/v3")).reason == "host_not_allowed"


def test_d02_recorded_forecast_parses_with_model_labels() -> None:
    fetched = datetime.fromisoformat(FORECAST["recorded_at"])
    forecast = parse_forecast(FORECAST["body"], fetched)
    assert forecast.state == "ok"
    assert len(forecast.hours) == len(FORECAST["body"]["hourly"]["time"])
    assert forecast.label == "regional model (CAMS global, ~45 km)"
    assert "Open-Meteo" in forecast.attribution
    assert "CAMS" in forecast.attribution
    assert forecast.model_run_at is None
    assert forecast.processing_ms == Decimal(str(FORECAST["body"]["generationtime_ms"]))
    first = forecast.hours[0]
    assert first.start.utcoffset() == timedelta(0)
    assert first.evidence_kind == "forecast"
    assert first.source_id == "cams.model"


@pytest.mark.parametrize(
    ("mutate", "reason"),
    [
        (lambda b: b["hourly"]["pm2_5"].pop(), "length_mismatch"),
        (lambda b: b["hourly_units"].update(pm2_5="mg/m³"), "unit_mismatch"),
        (
            lambda b: b["hourly"]["time"].__setitem__(0, "2026-11-21T00:00+05:30"),
            "unexpected_offset",
        ),
        (lambda b: b.pop("hourly"), "forecast_shape"),
        (lambda b: b.update(generationtime_ms={}), "bad_row"),
    ],
)
def test_d02_forecast_contract_violations_degrade(mutate, reason) -> None:
    body = copy.deepcopy(FORECAST["body"])
    mutate(body)
    forecast = parse_forecast(body, NOW)
    assert (forecast.state, forecast.reason, forecast.hours) == ("degraded", reason, ())


async def test_d02_forecast_request_parameters() -> None:
    route = Route({"/v1/air-quality": [(200, FORECAST["body"])]})
    async with httpx.AsyncClient(transport=httpx.MockTransport(route)) as client:
        forecast = await fetch_forecast(
            Decimal("28.646835"), Decimal("77.316032"), NOW, client=client
        )
    params = route.requests[0].url.params
    assert forecast.state == "ok"
    assert (params["hourly"], params["domains"], params["timezone"]) == (
        "pm2_5",
        "cams_global",
        "GMT",
    )
    assert (params["forecast_days"], params["past_days"]) == ("2", "1")


# ---------------------------------------------------------------- R01, R02, R06, R07 freshness


def model(values: dict[int, str]) -> Forecast:
    times = [f"2026-11-22T{h:02d}:00" for h in sorted(values)]
    body = {
        "hourly": {"time": times, "pm2_5": [float(values[h]) for h in sorted(values)]},
        "hourly_units": {"pm2_5": "μg/m³"},
    }
    return parse_forecast(body, NOW)


async def observation(rows: list[dict]):
    return await live(openaq(hours={"/sensors/1001/hours": [(200, hours_body(rows))]}))


async def test_r01_stale_value_keeps_its_time_and_blocks_ranking() -> None:
    obs = await observation([hour_row(h, 200 + h) for h in range(2, 7)])
    verdict = assess_freshness(
        obs, model({5: "205"}), NOW, "matched", WindowComparison(Decimal("50"), 60)
    )
    assert "stale" in verdict.warnings
    assert verdict.rankable is False
    assert obs.latest.end == datetime(2026, 11, 22, 6, tzinfo=UTC)


def test_r02_null_forecast_hour_is_a_gap_not_zero() -> None:
    body = {
        "hourly": {"time": ["2026-11-22T08:00", "2026-11-22T09:00"], "pm2_5": [None, 120.5]},
        "hourly_units": {"pm2_5": "μg/m³"},
    }
    forecast = parse_forecast(body, NOW)
    assert forecast.hours[0].value is None
    assert forecast.hours[0].quality == "missing"


@pytest.mark.parametrize(("duration_min", "contact_delta"), [(30, "5"), (60, "10"), (120, "20")])
async def test_r06_model_gap_larger_than_window_difference_suppresses_ranking(
    duration_min, contact_delta
) -> None:
    obs = await observation([hour_row(h, 300 if h == 9 else 200 + h) for h in range(3, 10)])
    comparison = WindowComparison(Decimal(contact_delta), duration_min)
    at_threshold = assess_freshness(obs, model({8: "290"}), NOW, "matched", comparison)
    assert "model_gap" in at_threshold.warnings
    big_gap = assess_freshness(obs, model({8: "120"}), NOW, "matched", comparison)
    assert "model_gap" in big_gap.warnings
    small_gap = assess_freshness(obs, model({8: "295"}), NOW, "matched", comparison)
    assert small_gap.rankable is True


async def test_r07_flatline_flagged_but_isolated_high_value_kept() -> None:
    flat = await observation([hour_row(h, 250) for h in range(2, 10)])
    verdict = assess_freshness(
        flat, model({8: "250"}), NOW, "matched", WindowComparison(Decimal("100"), 60)
    )
    assert "flatline" in verdict.warnings
    spiky = await observation([hour_row(h, 900 if h == 6 else 200 + h) for h in range(3, 10)])
    assert any(h.value == Decimal("900") for h in spiky.hours)
    spiky_verdict = assess_freshness(
        spiky, model({8: "209"}), NOW, "matched", WindowComparison(Decimal("100"), 60)
    )
    assert "flatline" not in spiky_verdict.warnings


async def test_freshness_rules_for_distance_overlap_and_forecast_age() -> None:
    obs = await observation([hour_row(h, 200 + h) for h in range(3, 10)])
    far = assess_freshness(
        obs, model({8: "209"}), NOW, "distant", WindowComparison(Decimal("50"), 60)
    )
    assert "station_distant" in far.warnings
    no_overlap = assess_freshness(
        obs, model({20: "209"}), NOW, "matched", WindowComparison(Decimal("50"), 60)
    )
    assert "no_overlap" in no_overlap.warnings
    old = parse_forecast(
        {
            "hourly": {"time": ["2026-11-22T08:00"], "pm2_5": [209]},
            "hourly_units": {"pm2_5": "µg/m³"},
        },
        NOW - timedelta(hours=3),
    )
    assert (
        "forecast_stale"
        in assess_freshness(obs, old, NOW, "matched", WindowComparison(Decimal("50"), 60)).warnings
    )


# ---------------------------------------------------------------- D03 / R27 orders


@pytest.mark.parametrize(
    ("day", "after", "status"),
    [
        (date(2026, 11, 5), None, "no_record"),
        (date(2026, 11, 6), None, "transition_unverified"),
        (date(2026, 11, 6), "order.invoke", "stage_active"),
        (date(2026, 11, 12), None, "stage_active"),
        (date(2026, 11, 17), None, "transition_unverified"),
        (date(2026, 11, 17), "order.invoke", "stage_active"),
        (date(2026, 11, 17), "order.revoke", "stage_revoked"),
        (date(2026, 11, 18), None, "stage_revoked"),
    ],
)
def test_d03_dated_orders_resolve_by_date_only(day, after, status) -> None:
    assert resolve_order("delhi_ncr", day, after).status == status


def test_d03_twelfth_november_is_stage_iii_with_order_slots() -> None:
    state = resolve_order("delhi_ncr", date(2026, 11, 12))
    assert state.stage == "III"
    assert state.continuing_stages == ("I", "II")
    assert "order.oct30" in state.scoped_rule_ids
    slots = {s.id: s for s in state.slots}
    assert slots["order.date"].display == "06 Nov 2026"
    assert slots["order.aqi"].display == "382"
    assert "Very Poor" in slots["order.aqi"].unit


def test_r27_revocation_keeps_scoped_direction_and_rejects_blanket_construction() -> None:
    revoked = resolve_order("delhi_ncr", date(2026, 11, 18))
    assert revoked.status == "stage_revoked"
    assert revoked.continuing_stages == ("I", "II")
    assert "order.oct30" in revoked.scoped_rule_ids
    assert {s.id: s for s in revoked.slots}["order.aqi"].display == "204"
    assert resolve_order("delhi_ncr", date(2026, 11, 21)).scoped_rule_ids == ("edu.revoke",)
    assert claims_blanket_construction("Good news: all construction may resume!")
    assert not claims_blanket_construction("Stage III revoked; Stages I and II continue.")


def test_r27_out_of_ncr_and_school_scope() -> None:
    assert resolve_order("mumbai", date(2026, 11, 12)).status == "out_of_scope"
    edu = next(o for o in load_orders() if o.id == "edu.revoke")
    assert edu.applicable_audiences == ("schools_covered_by_doe_circular_2026_11_17",)


def test_r27_stage_is_never_inferred_from_aqi() -> None:
    assert not any("aqi" in name for name in inspect.signature(resolve_order).parameters)
    assert naqi_category(382, "naqi_india", registry().bands("naqi_bands")) == "Very Poor"


def test_d03_latest_mode_needs_a_check_within_24_hours() -> None:
    # The latest order's own check date (the 17 Nov order was re-read on 28 Nov 2026, DOC-01).
    checked = max(o.checked_at for o in load_orders() if o.jurisdiction == "delhi_ncr")
    noon = datetime(checked.year, checked.month, checked.day, 12, tzinfo=UTC)
    fresh = resolve_order("delhi_ncr", checked, now=noon)
    stale = resolve_order("delhi_ncr", checked + timedelta(days=2), now=noon + timedelta(days=2))
    assert fresh.verified_recently is True
    assert stale.verified_recently is False
    assert stale.last_verified == checked


def test_r27_fixture_orders_keep_jurisdictions_apart() -> None:
    doc = json.loads((ROOT / "tests/fixtures/orders.json").read_text(encoding="utf-8"))
    extra = tuple(OrderEvent.model_validate_json(json.dumps(o)) for o in doc["orders"])
    merged = (*load_orders(), *extra)
    # An out-of-NCR invocation never changes the Delhi NCR state.
    assert resolve_order("delhi_ncr", date(2026, 11, 12), orders=merged).status == "stage_active"
    # A later NCR re-invocation is picked up on dates after it, unverified on its own day.
    assert resolve_order("delhi_ncr", date(2026, 11, 25), orders=merged).status == (
        "transition_unverified"
    )
    later = resolve_order("delhi_ncr", date(2026, 11, 26), orders=merged)
    assert later.status == "stage_active"
    assert later.order_ids[-1] == "test.invoke.ncr"
