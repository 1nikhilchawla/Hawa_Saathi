"""CAMS global PM2.5 forecast via the Open-Meteo Air Quality API, plus Latest-mode QA rules.

The forecast is a regional model (~45 km). Times are stored in UTC and rendered in IST.
`generationtime_ms` is processing latency, never the model run time, which stays unknown.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any, Literal

import httpx

from app.adapters import fetch_json
from app.adapters.cpcb import Fetcher, LiveObservation, flatline, same_unit
from app.config import registry
from app.models import Hour

URL = "https://air-quality-api.open-meteo.com/v1/air-quality"
LABEL = "regional model (CAMS global, ~45 km)"
ATTRIBUTION = "Open-Meteo Air Quality API; Copernicus Atmosphere Monitoring Service (CAMS)"
SOURCE_ID = "cams.model"


@dataclass(frozen=True, slots=True)
class Forecast:
    """Parsed model samples with fetch time; the model run time is unknown unless supplied."""

    state: Literal["ok", "degraded"]
    reason: str | None
    hours: tuple[Hour, ...]
    fetched_at: datetime | None
    model_run_at: datetime | None = None
    processing_ms: Decimal | None = None
    label: str = LABEL
    attribution: str = ATTRIBUTION


def _degraded(reason: str, fetched_at: datetime | None) -> Forecast:
    return Forecast("degraded", reason, (), fetched_at)


def parse_forecast(body: Any, fetched_at: datetime) -> Forecast:
    """Validate equal-length hourly arrays and µg/m³ units, then build forecast hours."""
    try:
        times = body["hourly"]["time"]
        values = body["hourly"]["pm2_5"]
        units = body["hourly_units"]["pm2_5"]
    except (KeyError, TypeError):
        return _degraded("forecast_shape", fetched_at)
    if not isinstance(times, list) or not isinstance(values, list) or len(times) != len(values):
        return _degraded("length_mismatch", fetched_at)
    if not same_unit(units):
        return _degraded("unit_mismatch", fetched_at)
    hours: list[Hour] = []
    for raw_time, raw_value in zip(times, values, strict=True):
        try:
            start = datetime.fromisoformat(str(raw_time))
            value = None if raw_value is None else Decimal(str(raw_value))
        except (ValueError, InvalidOperation):
            return _degraded("bad_row", fetched_at)
        if start.tzinfo is not None:
            return _degraded("unexpected_offset", fetched_at)
        if value is not None and (not value.is_finite() or value < 0):
            return _degraded("bad_row", fetched_at)
        start = start.replace(tzinfo=UTC)
        hours.append(
            Hour(
                station_id="cams_global",
                parameter="pm25",
                unit="µg/m³",
                start=start,
                end=start + timedelta(hours=1),
                value=value,
                source_id=SOURCE_ID,
                evidence_kind="forecast",
                coverage_pct=None,
                quality="missing" if value is None else "reported",
            )
        )
    try:
        latency = body.get("generationtime_ms")
        processing_ms = None if latency is None else Decimal(str(latency))
    except InvalidOperation:
        return _degraded("bad_row", fetched_at)
    if processing_ms is not None and (not processing_ms.is_finite() or processing_ms < 0):
        return _degraded("bad_row", fetched_at)
    return Forecast("ok", None, tuple(hours), fetched_at, processing_ms=processing_ms)


async def fetch_forecast(
    lat: Decimal,
    lon: Decimal,
    now: datetime,
    *,
    client: httpx.AsyncClient,
    fetch: Fetcher = fetch_json,
) -> Forecast:
    """GET the CAMS global hourly PM2.5 forecast for a point."""
    reg = registry()
    params = {
        "latitude": str(lat),
        "longitude": str(lon),
        "hourly": "pm2_5",
        "domains": "cams_global",
        "timezone": "GMT",
        "forecast_days": str(reg.int("forecast_days")),
        "past_days": str(reg.int("forecast_past_days")),
    }
    got = await fetch(client, URL, params=params)
    if got.body is None:
        return _degraded(got.reason or "outage", None)
    return parse_forecast(got.body, now)


@dataclass(frozen=True, slots=True)
class Freshness:
    """Latest-mode QA verdict: precise ranking only when there are no warnings."""

    warnings: tuple[str, ...]

    @property
    def rankable(self) -> bool:
        """True when a precise window ranking may be shown."""
        return not self.warnings


@dataclass(frozen=True, slots=True)
class WindowComparison:
    """Contact difference in µg·h/m³ and both windows' duration in minutes."""

    contact_difference_ug_h_m3: Decimal
    duration_min: int


def _observation_warnings(obs: LiveObservation, now: datetime) -> list[str]:
    """Staleness, future stamps, QA flags and flatlines in the live series."""
    latest = obs.latest
    if obs.state != "ok" or latest is None:
        return [obs.reason or "observation_unavailable"]
    warnings: list[str] = []
    if latest.end > now:
        warnings.append("future_timestamp")
    elif now - latest.end > timedelta(hours=registry().int("obs_age")):
        warnings.append("stale")
    if any(h.quality in ("suspect", "partial") for h in obs.hours):
        warnings.append("qa_flag")
    if flatline(obs.hours):
        warnings.append("flatline")
    return warnings


def assess_freshness(
    obs: LiveObservation,
    forecast: Forecast,
    now: datetime,
    station_state: str,
    comparison: WindowComparison | None,
) -> Freshness:
    """Apply the Latest-mode rules; each failed rule adds a warning that suppresses ranking.

    Args:
        obs: live station result.
        forecast: CAMS forecast result.
        now: current time (aware).
        station_state: matched, distant or unmapped.
        comparison: candidate contact difference and duration, or None for feed-only QA.
    """
    warnings = [] if station_state == "matched" else [f"station_{station_state}"]
    warnings += _observation_warnings(obs, now)
    if forecast.state != "ok" or forecast.fetched_at is None:
        warnings.append(forecast.reason or "forecast_unavailable")
    elif now - forecast.fetched_at > timedelta(hours=registry().int("forecast_age")):
        warnings.append("forecast_stale")
    latest = obs.latest
    if latest is not None and latest.value is not None and forecast.state == "ok":
        model = model_at(forecast.hours, latest.start)
        if model is None:
            warnings.append("no_overlap")
        elif comparison is None:
            warnings.append("comparison_not_assessed")
        else:
            concentration_gap_ugm3 = abs(latest.value - model)
            mean_window_difference_ugm3 = (
                abs(comparison.contact_difference_ug_h_m3)
                * registry().dec("min_per_hour")
                / comparison.duration_min
            )
            if concentration_gap_ugm3 >= mean_window_difference_ugm3:
                warnings.append("model_gap")
    return Freshness(tuple(dict.fromkeys(warnings)))


def model_at(hours: Sequence[Hour], start: datetime) -> Decimal | None:
    """Model value for the hour containing `start` (piecewise-constant approximation)."""
    for hour in hours:
        if hour.start <= start < hour.end:
            return hour.value
    return None
