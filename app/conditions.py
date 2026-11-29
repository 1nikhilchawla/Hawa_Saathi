"""Display blocks for `GET /v1/conditions`: greeting, station hero and the regional model card.

Everything here is a published value or a time label. Station readings and the regional model
are kept in separate blocks and never merged; the model block says whether it may rank windows.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from decimal import Decimal
from typing import Any, Literal

from app.adapters.cpcb import LiveObservation
from app.adapters.forecast import SOURCE_ID as MODEL_SOURCE
from app.adapters.forecast import Forecast
from app.calculators import round_display, text_slot
from app.config import load_json, registry
from app.models import Hour, Slot, decimal_text

ZONE_LABEL = "IST"
Greeting = Literal["morning", "afternoon", "evening"]


@dataclass(frozen=True, slots=True)
class Locality:
    """A locality the household can choose, with its published coordinates (if any)."""

    id: str
    label_en: str
    label_hi: str
    lat: Decimal | None
    lon: Decimal | None


def localities() -> tuple[Locality, ...]:
    """Every locality in `data/stations.json`, in display order."""
    rows: Sequence[Mapping[str, Any]] = load_json("stations.json")["localities"]  # type: ignore[assignment]  # Shipped locality rows.
    return tuple(
        Locality(
            id=str(row["id"]),
            label_en=str(row["label_en"]),
            label_hi=str(row["label_hi"]),
            lat=None if row["lat"] is None else Decimal(str(row["lat"])),
            lon=None if row["lon"] is None else Decimal(str(row["lon"])),
        )
        for row in rows
    )


def locality(locality_id: str) -> Locality | None:
    """One locality by ID, or None when the build does not know it."""
    return next((loc for loc in localities() if loc.id == locality_id), None)


def greeting_for(now_local: datetime) -> Greeting:
    """Time-of-day greeting (no name) from the registry's IST switch hours."""
    hour = now_local.hour
    if hour < registry().int("greeting_afternoon"):
        return "morning"
    if hour < registry().int("greeting_evening"):
        return "afternoon"
    return "evening"


def distance_slot(distance_km: Decimal) -> Slot:
    """Station distance rounded for display (`round_distance`)."""
    return text_slot(
        slot_id="station.distance",
        value=decimal_text(distance_km),
        display=decimal_text(round_display(distance_km, "round_distance")),
        unit="km",
        fmt="count",
        source_id="contract.build",
        evidence_kind="study-based scenario",
    )


def _period(hour: Hour, zone: tzinfo) -> str:
    """'HH:MM–HH:MM IST, DD Mon YYYY' for an hour, in the display zone."""
    start = hour.start.astimezone(zone)
    end = hour.end.astimezone(zone)
    return f"{start:%H:%M}–{end:%H:%M} {ZONE_LABEL}, {start:%d %b %Y}"


def reading_slot(slot_id: str, hour: Hour, zone: tzinfo) -> Slot:
    """A published hourly PM2.5 value with its period; never computed."""
    shown = "" if hour.value is None else decimal_text(hour.value)
    return text_slot(
        slot_id=slot_id,
        value=shown,
        display=shown or "no reading",
        unit=hour.unit,
        fmt="count",
        source_id=hour.source_id,
        evidence_kind=hour.evidence_kind,
        period=_period(hour, zone),
    )


def replay_hour(hours: Sequence[Hour], day: date, clock: time, zone: tzinfo) -> Hour | None:
    """Newest recorded hour with a value that had ended by this time of day on the archive date.

    The archive is a past day, so the hero shows what the station recorded at the same time of
    day, labelled with its real date; before the first complete hour there is nothing to show.
    """
    day_start = datetime.combine(day, time(0, 0), tzinfo=zone)
    elapsed = timedelta(hours=clock.hour, minutes=clock.minute)
    done = [h for h in hours if h.value is not None and h.end - day_start <= elapsed]
    return done[-1] if done else None


def archive_hero(
    hours: Sequence[Hour], day: date, now_local: datetime, zone: tzinfo
) -> dict[str, Any]:
    """Station hero for archive mode: the recorded hour matching the current time of day."""
    hour = replay_hour(hours, day, now_local.time(), zone)
    slot = None if hour is None else reading_slot("hero.pm", hour, zone)
    label = None
    if hour is not None:
        label = f"{hour.start.astimezone(zone):%H:%M}–{hour.end.astimezone(zone):%H:%M}"
    return {
        "status": "recorded",
        "recorded_on": f"{day:%d %b %Y}",
        "hour": label,
        "age": None,
        "slot": None if slot is None else slot.model_dump(mode="json"),
    }


def now_for(replay_clock: time | None, zone: tzinfo) -> datetime:
    """The current instant, or today at REPLAY_CLOCK in `zone` when one is pinned."""
    now = datetime.now(UTC)
    if replay_clock is None:
        return now
    today = now.astimezone(zone).date()
    return datetime.combine(today, replay_clock, tzinfo=zone).astimezone(UTC)


def live_hero(obs: LiveObservation, now: datetime, zone: tzinfo) -> dict[str, Any]:
    """Station hero for Latest mode: the newest complete live hour and how long ago it ended."""
    latest = obs.latest
    if obs.state != "ok" or latest is None or latest.value is None:
        return {"status": "unavailable", "recorded_on": None, "age": None, "slot": None}
    minutes = max(0, int((now - latest.end).total_seconds() // 60))
    return {
        "status": "live",
        "recorded_on": None,
        "age": f"{minutes} min",
        "slot": reading_slot("hero.pm", latest, zone).model_dump(mode="json"),
    }


def regional_block(
    forecast: Forecast, now: datetime, zone: tzinfo, *, rank_eligible: bool, rank_reason: str | None
) -> dict[str, Any]:
    """The CAMS regional model card: its own label, valid time and today's hours.

    It is never a station reading. `rank_eligible` is True only when every Latest-mode QA rule
    passed; otherwise `rank_reason` says why the model does not rank windows.
    """
    base: dict[str, Any] = {
        "label": forecast.label,
        "attribution": forecast.attribution,
        "source_id": MODEL_SOURCE,
        "evidence_kind": "forecast",
        "rank_eligible": rank_eligible,
        "rank_reason": None if rank_eligible else rank_reason,
    }
    if forecast.state != "ok":
        return {
            **base,
            "state": "unavailable",
            "reason": forecast.reason,
            "current": None,
            "hours": [],
        }
    today = now.astimezone(zone).date()
    hours = [h for h in forecast.hours if h.start.astimezone(zone).date() == today]
    current = next((h for h in hours if h.start <= now < h.end), None)
    return {
        **base,
        "state": "available",
        "reason": None,
        "current": None
        if current is None
        else reading_slot("regional.pm", current, zone).model_dump(mode="json"),
        "hours": [
            reading_slot(f"regional.{h.start.astimezone(zone):%H%M}", h, zone).model_dump(
                mode="json"
            )
            for h in hours
        ],
    }
