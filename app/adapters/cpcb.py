"""Live CPCB station hours via the OpenAQ v3 redistribution ("CPCB via OpenAQ").

Steps: verify location 235 (provider CPCB, exact station name, coordinates), select PM2.5 mass
sensors, fetch the last 24 h of hourly data, keep rows whose period is exactly one hour with
matching units, mark partial coverage, and pick the newest complete hour. Same-quality sensors
that disagree give `conflicting_sensors`; values are never averaged. Every failure degrades with
a reason and never produces zeros.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Final, Literal

import httpx

from app.adapters import Fetched, fetch_json
from app.config import load_json, registry
from app.models import Hour, Quality

LABEL = "CPCB via OpenAQ"
BASE = "https://api.openaq.org/v3"
UNIT: Final = "µg/m³"
SOURCE_ID = "obs.live"
FULL_COVERAGE = Decimal(100)

Fetcher = Callable[..., Awaitable[Fetched]]


@dataclass(frozen=True, slots=True)
class LiveObservation:
    """Outcome of a live station fetch."""

    state: Literal["ok", "degraded", "conflicting_sensors"]
    reason: str | None
    hours: tuple[Hour, ...]
    latest: Hour | None
    sensor_id: int | None
    label: str = LABEL


def _degraded(reason: str) -> LiveObservation:
    return LiveObservation("degraded", reason, (), None, None)


def same_unit(text: object) -> bool:
    """True when a units string is NFKC-equal to µg/m³ (micro sign or Greek mu)."""
    if not isinstance(text, str):
        return False
    return unicodedata.normalize("NFKC", text) == unicodedata.normalize("NFKC", UNIT)


def station_for(locality: str) -> Mapping[str, Any] | None:
    """The OpenAQ-mapped station record for a locality, if any."""
    doc = load_json("stations.json")
    localities = {loc["id"]: loc for loc in doc["localities"]}  # type: ignore[attr-defined]  # Shipped locality rows.
    stations = {s["id"]: s for s in doc["stations"]}  # type: ignore[attr-defined]  # Shipped station rows.
    loc = localities.get(locality)
    if loc is None or loc["station_id"] is None:
        return None
    return stations.get(loc["station_id"])


def check_location(body: Any, station: Mapping[str, Any]) -> str | None:
    """Return a mismatch reason, or None when provider, name and coordinates match."""
    try:
        result = body["results"][0]
        provider = str(result["provider"]["name"])
        name = str(result["name"])
        lat = Decimal(str(result["coordinates"]["latitude"]))
        lon = Decimal(str(result["coordinates"]["longitude"]))
    except (KeyError, IndexError, TypeError, InvalidOperation):
        return "location_shape"
    if "CPCB" not in provider.upper():
        return "provider_mismatch"
    if name != station["name"]:
        return "station_name_mismatch"
    tolerance = registry().dec("coord_tolerance")
    off_lat = abs(lat - Decimal(station["lat"])) > tolerance
    off_lon = abs(lon - Decimal(station["lon"])) > tolerance
    return "coordinate_mismatch" if off_lat or off_lon else None


def pm25_sensor_ids(body: Any) -> list[int]:
    """IDs of sensors whose parameter is pm25 in mass units."""
    ids: list[int] = []
    rows = body.get("results", []) if isinstance(body, dict) else []
    for sensor in rows:
        parameter = sensor.get("parameter", {}) if isinstance(sensor, dict) else {}
        if parameter.get("name") == "pm25" and same_unit(parameter.get("units")):
            ids.append(int(sensor["id"]))
    return ids


def _aware(raw: object) -> datetime | None:
    """Parse an ISO timestamp that must carry a zone; naive or bad stamps return None."""
    if not isinstance(raw, str):
        return None
    try:
        stamp = datetime.fromisoformat(raw)
    except ValueError:
        return None
    return stamp if stamp.tzinfo is not None else None


def _quality(value: Decimal | None, flagged: bool, pct: Decimal | None) -> Quality:
    """Missing, QA-suspect, partial-coverage or fully reported."""
    if value is None:
        return "missing"
    if flagged or value == 0:
        return "suspect"
    if pct is None or pct < FULL_COVERAGE:
        return "partial"
    return "reported"


def parse_hours(body: Any, now: datetime) -> tuple[Hour, ...]:
    """Convert OpenAQ hourly rows to Hours; rows with zone, unit or period errors are dropped."""
    hours: list[Hour] = []
    rows = body.get("results", []) if isinstance(body, dict) else []
    for row in rows:
        try:
            period = row["period"]
            start = _aware(period["datetimeFrom"]["utc"])
            end = _aware(period["datetimeTo"]["utc"])
            units = row["parameter"]["units"]
            raw_value = row["value"]
            coverage = row.get("coverage")
            pct_raw = None if coverage is None else coverage.get("percentComplete")
            flagged = bool((row.get("flagInfo") or {}).get("hasFlags"))
        except (KeyError, TypeError, AttributeError):
            continue
        if start is None or end is None or end - start != timedelta(hours=1) or end > now:
            continue
        if not same_unit(units):
            continue
        try:
            value = None if raw_value is None else Decimal(str(raw_value))
            pct = None if pct_raw is None else Decimal(str(pct_raw))
        except InvalidOperation:
            continue
        if value is not None and (not value.is_finite() or value < 0):
            continue
        if pct is not None and not pct.is_finite():
            continue
        hours.append(
            Hour(
                station_id="av_dpcc",
                parameter="pm25",
                unit=UNIT,
                start=start,
                end=end,
                value=value,
                source_id=SOURCE_ID,
                evidence_kind="archived observation",
                coverage_pct=pct,
                quality=_quality(value, flagged, pct),
            )
        )
    return tuple(sorted(hours, key=lambda h: h.start))


def newest_complete(
    per_sensor: Mapping[int, Sequence[Hour]],
) -> tuple[Hour | None, int | None, bool]:
    """Newest complete hour across sensors; True as third item when sensors disagree."""
    newest: dict[datetime, list[tuple[int, Hour]]] = {}
    for sensor_id, hours in per_sensor.items():
        for hour in hours:
            if hour.quality == "reported":
                newest.setdefault(hour.start, []).append((sensor_id, hour))
    if not newest:
        return None, None, False
    candidates = newest[max(newest)]
    if len({h.value for _, h in candidates}) > 1:
        return None, None, True
    sensor_id, hour = candidates[0]
    return hour, sensor_id, False


async def fetch_cpcb_hours(
    locality: str,
    now: datetime,
    *,
    client: httpx.AsyncClient,
    api_key: str | None,
    fetch: Fetcher = fetch_json,
) -> LiveObservation:
    """Fetch and validate the latest complete PM2.5 hour for a mapped locality."""
    station = station_for(locality)
    if station is None:
        return _degraded("unknown_station")
    if not api_key:
        return _degraded("missing_key")
    headers = {"X-API-Key": api_key}
    location_id = station["openaq_location_id"]
    loc = await fetch(client, f"{BASE}/locations/{location_id}", headers=headers)
    if loc.body is None:
        return _degraded(loc.reason or "outage")
    mismatch = check_location(loc.body, station)
    if mismatch is not None:
        return _degraded(mismatch)
    sensors = await fetch(client, f"{BASE}/locations/{location_id}/sensors", headers=headers)
    if sensors.body is None:
        return _degraded(sensors.reason or "outage")
    ids = pm25_sensor_ids(sensors.body)
    if not ids:
        return _degraded("no_pm25_sensor")
    now_utc = now.astimezone(UTC)
    params = {
        "datetime_from": (now_utc - timedelta(days=1)).isoformat().replace("+00:00", "Z"),
        "datetime_to": now_utc.isoformat().replace("+00:00", "Z"),
        "limit": str(registry().int("live_page_limit")),
    }
    per_sensor: dict[int, tuple[Hour, ...]] = {}
    for sid in ids:
        got = await fetch(client, f"{BASE}/sensors/{sid}/hours", params=params, headers=headers)
        if got.body is None:
            return _degraded(got.reason or "outage")
        per_sensor[sid] = parse_hours(got.body, now)
    latest, sensor_id, conflict = newest_complete(per_sensor)
    if conflict:
        return LiveObservation("conflicting_sensors", "conflicting_sensors", (), None, None)
    if latest is None or sensor_id is None:
        return _degraded("no_complete_hour")
    return LiveObservation("ok", None, per_sensor[sensor_id], latest, sensor_id)


def flatline(hours: Sequence[Hour]) -> bool:
    """True when `flatline_run` consecutive hours carry the identical published value."""
    run, last = 0, None
    for hour in hours:
        if hour.value is None:
            run, last = 0, None
            continue
        run = run + 1 if hour.value == last else 1
        last = hour.value
        if run >= registry().int("flatline_run"):
            return True
    return False
