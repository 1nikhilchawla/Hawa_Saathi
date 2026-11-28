"""Deterministic planner: safety → legal/activity exclusions → fixed events → ranking → receipts.

The planner owns every number, date, source and safety decision in a plan. It is pure apart from
reading the shipped data files; Latest-mode hours are passed in by the caller.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from datetime import date, datetime, time, timezone
from decimal import Decimal
from functools import lru_cache

from app.adapters.archive import IST_OFFSET, load_archive
from app.adapters.orders import resolve_order
from app.calculators import (
    CALC_VERSION,
    DEMO_INPUT,
    USER_INPUT,
    help_number_slot,
    text_slot,
    unknown_receipt,
)
from app.calculators.emissions import meal_delta, retime_delta, trip_delta
from app.calculators.exposure import (
    BOUNDARY,
    UNIT,
    Window,
    compare_contact,
    contact,
    rank_windows,
    window_slot,
)
from app.calculators.indoor import size_room
from app.config import load_json, registry
from app.models import (
    Constraint,
    Context,
    Event,
    EventMark,
    EventWindow,
    Hour,
    Inputs,
    Markers,
    Plan,
    PlanRequest,
    Profile,
    Ranking,
    Receipt,
    SafetyFlags,
    SafetyResult,
    SeriesPoint,
    Slot,
    Station,
    Ventilation,
    WindowMark,
)
from app.safety.gate import assess_safety

IST = timezone(IST_OFFSET)
FREE_ACTION = "free.skip_incense"
PLAN_VERSION = f"plan-{CALC_VERSION}"


# ---------------------------------------------------------------- stations


@lru_cache(maxsize=1)
def _stations() -> dict[str, object]:
    """The station and locality register."""
    return load_json("stations.json")


def haversine_km(lat1: Decimal, lon1: Decimal, lat2: Decimal, lon2: Decimal) -> Decimal:
    """Great-circle distance using the registry's mean Earth radius (design approximation)."""
    radius = float(registry().dec("earth_radius_km"))
    p1, p2 = math.radians(float(lat1)), math.radians(float(lat2))
    dphi, dlmb = p2 - p1, math.radians(float(lon2) - float(lon1))
    a = math.sin(dphi / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dlmb / 2) ** 2
    return Decimal(repr(2 * radius * math.asin(math.sqrt(a))))


def match_coordinates(lat: Decimal, lon: Decimal) -> tuple[Station | None, str]:
    """Nearest station to a point; 'distant' at or beyond `distance_flag` km."""
    stations = list(_stations()["stations"])  # type: ignore[call-overload]
    best: tuple[Decimal, dict[str, str]] | None = None
    for raw in stations:
        km = haversine_km(lat, lon, Decimal(raw["lat"]), Decimal(raw["lon"]))
        if best is None or km < best[0]:
            best = (km, raw)
    if best is None:
        return None, "unmapped"
    km, raw = best
    station = Station(
        id=raw["id"], name=raw["name"], distance_km=km, source_id=raw["archive_source_id"]
    )
    if km >= registry().dec("distance_flag"):
        return station, "distant"
    return station, "matched"


def match_station(locality: str) -> tuple[Station | None, str, str]:
    """Map a locality ID to (station, state, jurisdiction).

    A locality without coordinates or unknown to the build stays unmapped. One with coordinates
    is matched to its nearest station with data; at or beyond `distance_flag` km it is
    `distant`, so its times are never compared on another place's readings.
    """
    for raw in _stations()["localities"]:  # type: ignore[attr-defined]
        if raw["id"] == locality:
            if raw["lat"] is None:
                return None, "unmapped", str(raw["jurisdiction"])
            station, state = match_coordinates(Decimal(raw["lat"]), Decimal(raw["lon"]))
            return station, state, str(raw["jurisdiction"])
    return None, "unmapped", "unknown"


# ---------------------------------------------------------------- inputs


def to_window(day: date, window: EventWindow) -> Window:
    """Turn a confirmed HH:MM start and duration into an aware IST window."""
    hh, mm = (int(x) for x in window.start.split(":"))
    start = datetime.combine(day, time(hh, mm), tzinfo=IST)
    from datetime import timedelta

    return start, start + timedelta(minutes=window.duration_min)


def _at(day: date, hhmm: str) -> datetime:
    """Aware IST datetime for HH:MM on `day`."""
    hh, mm = (int(x) for x in hhmm.split(":"))
    return datetime.combine(day, time(hh, mm), tzinfo=IST)


def demo_request() -> PlanRequest:
    """The public reference scenario: archive replay plus the simulated demo household."""
    demo = load_json("demo.json")
    events = demo["events"]
    if not isinstance(events, list):
        raise TypeError("demo events must be a list")
    fixed = tuple(
        Event(id=e["id"], kind=e["kind"], activity=e["activity"], mode=e["mode"])
        for e in events
        if e["fixed"]
    )
    flexible = tuple(
        Event(id=e["id"], kind=e["kind"], activity=e["activity"], mode=e["mode"])
        for e in events
        if not e["fixed"]
    )
    payload = {
        "profile": {
            "locality": demo["locality"],
            "language": demo["language"],
            "fixed": [f.model_dump() for f in fixed],
            "flexible": [f.model_dump() for f in flexible],
            "room": demo["room"],
            "budget": demo["budget"],
            "adult_managed": demo["adult_managed"],
            "risk_group": demo["risk_group"],
            "current_fuel": demo["current_fuel"],
            "ventilation": demo["ventilation"],
            "safety": demo["safety"],
            "reason": demo["reason"],
            "revision": 0,
        },
        "inputs": {
            "event_windows": [
                {"event": e["id"], "start": e["start"], "duration_min": e["duration_min"]}
                for e in events
            ],
            "allowed_span": demo["allowed_span"],
            "constraint": None,
            "trip": demo["trip"],
            "meal": demo["meal"],
            "room": demo["room_dims"],
            "action_confirmed": False,
        },
        "context": {
            "mode": "archive",
            "locality": demo["locality"],
            "as_of": demo["archive_date"],
            "scenario_version": demo["version"],
            "language": demo["language"],
        },
    }
    return PlanRequest.model_validate_json(json.dumps(payload))


def pin_event(profile: Profile, event_id: str) -> Profile:
    """'I can't change this': make a flexible event fixed and bump the revision."""
    moving = [e for e in profile.flexible if e.id == event_id]
    if not moving:
        return profile
    return profile.model_copy(
        update={
            "fixed": (*profile.fixed, *moving),
            "flexible": tuple(e for e in profile.flexible if e.id != event_id),
            "revision": profile.revision + 1,
        }
    )


def rebuild(
    request: PlanRequest,
    *,
    pin: str | None = None,
    constraint: Constraint | None = None,
    clear_constraint: bool = False,
    hours: Sequence[Hour] | None = None,
) -> tuple[PlanRequest, Plan]:
    """Apply one family change, bump the revision and rerun the full precedence chain."""
    profile = request.profile if pin is None else pin_event(request.profile, pin)
    inputs = request.inputs
    if constraint is not None or clear_constraint:
        inputs = inputs.model_copy(update={"constraint": None if clear_constraint else constraint})
        profile = profile.model_copy(update={"revision": profile.revision + 1})
    updated = request.model_copy(update={"profile": profile, "inputs": inputs})
    return updated, build_plan(updated, hours=hours)


# ---------------------------------------------------------------- plan


def _archive_hours(day: date) -> tuple[Hour, ...]:
    """Archive hours whose interval starts on `day` (IST)."""
    return tuple(h for h in load_archive() if h.start.astimezone(IST).date() == day)


def _gate(flags: SafetyFlags, ventilation: Ventilation, text: str) -> SafetyResult:
    """Run the safety gate first; nothing else in the plan may run before it."""
    return assess_safety(flags, text, ventilation)


def build_plan(
    request: PlanRequest,
    *,
    hours: Sequence[Hour] | None = None,
    text: str = "",
    hours_reason: str = "no_data",
) -> Plan:
    """Build a plan in strict precedence: safety, legal/activity, fixed events, ranking, receipts.

    Args:
        request: confirmed profile, inputs and context.
        hours: Latest-mode station hours; archive mode always uses the shipped extract.
        text: optional free text re-checked by the safety gate (never stored).
        hours_reason: why Latest-mode hours are absent (e.g. a freshness warning).
    """
    profile, inputs, ctx = request.profile, request.inputs, request.context
    safety = _gate(profile.safety, profile.ventilation, text)
    station, station_state, jurisdiction = match_station(profile.locality)
    help_slot = help_number_slot()
    if safety.state != "clear":
        help_actions = tuple(f"help.{k}" for k in safety.template_ids)
        if safety.question_id is not None:
            help_actions = (f"clarify.{safety.question_id}",)
        return Plan(
            version=PLAN_VERSION,
            context=ctx,
            matched_station=station,
            station_state=station_state,  # type: ignore[arg-type]
            safety=safety.state,
            safety_result=safety,
            action_ids=help_actions,
            fixed_events=(),
            ranking=None,
            receipts=(),
            slots=(help_slot,),
            source_ids=("help.india",),
            free_action_id=None,
            order=None,
            generation_mode="template",
            revision=profile.revision,
        )
    order = resolve_order(jurisdiction, ctx.as_of)
    # Another place's station readings are never shown or compared for this locality.
    series: tuple[Hour, ...] = (
        ()
        if station_state != "matched"
        else _archive_hours(ctx.as_of)
        if ctx.mode == "archive"
        else tuple(hours or ())
    )
    windows = {w.event: w for w in inputs.event_windows}
    fixed_ids = tuple(e.id for e in profile.fixed)
    events = {e.id: e for e in (*profile.fixed, *profile.flexible)}
    target = inputs.allowed_span.event if inputs.allowed_span else None
    ranking, exposure, extra_slots = _rank(
        series,
        ctx.as_of,
        inputs,
        target,
        events,
        windows,
        fixed_ids,
        station_state,
        order.status,
        hours_reason,
    )
    receipts: list[Receipt] = [exposure]
    input_id = USER_INPUT if inputs.origin == "user" else DEMO_INPUT
    if target is not None and target in events:
        receipts.append(retime_delta(events[target].mode, input_id=input_id))
    receipts.append(
        trip_delta([inputs.trip])
        if inputs.trip
        else unknown_receipt(
            "trip_direct_pm25", "g PM2.5", "boundary.trip", "estimate_unavailable", ("ef.car",)
        )
    )
    receipts.append(
        meal_delta(inputs.meal.before, inputs.meal.after, inputs.meal.equivalent, input_id=input_id)
        if inputs.meal
        else unknown_receipt(
            "meal_direct_pm25", "g PM2.5", "boundary.meal", "estimate_unavailable", ("ef.meal",)
        )
    )
    receipts.append(
        size_room(
            inputs.room.length_m,
            inputs.room.width_m,
            inputs.room.height_m,
            input_id=USER_INPUT if inputs.room.evidence == "user-reported" else input_id,
        )
        if inputs.room
        else unknown_receipt(
            "smoke_cadr", "m³/h", "boundary.room", "estimate_unavailable", ("room.epa",)
        )
    )
    receipts.append(
        unknown_receipt(
            "free_action",
            "g PM2.5",
            "boundary.free_action",
            "estimate_unavailable" if inputs.action_confirmed else "action_unconfirmed",
            ("health.india",),
            evidence_kind="user-reported" if inputs.action_confirmed else "simulated",
        )
    )
    actions = [f"keep_fixed.{i}" for i in fixed_ids]
    if ranking is not None and ranking.state == "ranked":
        actions.append("move_errand")
    if ranking is not None and ranking.reason_id == "activity_limit":
        actions.append("activity_limit")
    actions += [FREE_ACTION, "window_advice_withheld"]
    by_metric = {r.metric: r for r in receipts}
    if by_metric["trip_direct_pm25"].reason_id == "trip_saved":
        actions.append("commute.shared_ride")
    actions += tailored_actions(profile, by_metric)
    dated: tuple[Slot, ...] = ()
    if ctx.mode == "archive":
        dated = (
            text_slot(
                slot_id="replay.date",
                value=ctx.as_of.isoformat(),
                display=f"{ctx.as_of:%d %b %Y}",
                unit="date",
                fmt="date",
                source_id="obs.av.nov",
                evidence_kind="archived observation",
            ),
        )
    slots = _collect_slots(receipts, (*extra_slots, *order.slots, *dated, help_slot))
    sources = sorted(
        {s for r in receipts for s in r.source_ids}
        | set(order.order_ids)
        | {s.source_id for s in slots}
    )
    return Plan(
        version=PLAN_VERSION,
        context=ctx,
        matched_station=station,
        station_state=station_state,  # type: ignore[arg-type]
        safety="clear",
        safety_result=safety,
        action_ids=tuple(actions),
        fixed_events=fixed_ids,
        ranking=ranking,
        receipts=tuple(receipts),
        slots=slots,
        source_ids=tuple(sources),
        free_action_id=FREE_ACTION,
        order=order,
        generation_mode="template",
        revision=profile.revision,
        series=chart_series(series, ctx.as_of),
        series_source_id=series[0].source_id if series else None,
        series_evidence=series[0].evidence_kind if series else None,
        markers=chart_markers(series, ctx.as_of, inputs, target, windows, fixed_ids, ranking),
    )


TAILORED_ACTIONS = (
    "care.vulnerable_short_outdoors",
    "cook.lpg",
    "cook.already_clean",
    "cook.single_room_smoke",
    "room.info_only",
    "room.size_info",
)


def tailored_actions(profile: Profile, receipts: dict[str, Receipt]) -> list[str]:
    """Lifestyle-specific actions: risk group, fuel in use, room layout and budget change the plan.

    No number changes here; these choose which advice the household sees.
    """
    out: list[str] = []
    if profile.risk_group == "vulnerable":
        out.append("care.vulnerable_short_outdoors")
    fuel = profile.current_fuel
    if fuel in ("solid", "mixed") and receipts["meal_direct_pm25"].state == "estimated":
        out.append("cook.lpg")
    elif fuel in ("lpg", "electric"):
        out.append("cook.already_clean")
    if profile.room == "single" and fuel in ("solid", "mixed"):
        out.append("cook.single_room_smoke")
    if receipts["smoke_cadr"].state == "estimated":
        out.append("room.info_only" if profile.budget == "zero" else "room.size_info")
    return out


def _hhmm(moment: datetime) -> str:
    """'HH:MM' in IST."""
    return f"{moment.astimezone(IST):%H:%M}"


def _mark(start: datetime, end: datetime) -> WindowMark:
    return WindowMark(start=start, end=end, label=f"{_hhmm(start)}–{_hhmm(end)}")


def chart_series(hours: Sequence[Hour], day: date) -> tuple[SeriesPoint, ...]:
    """The hourly series for the chart: the same hours the ranking used, for `day` in IST."""
    return tuple(
        SeriesPoint(
            start=h.start.astimezone(IST),
            end=h.end.astimezone(IST),
            label=f"{_hhmm(h.start)}–{_hhmm(h.end)}",
            value=h.value if h.quality != "missing" else None,
            status="missing" if h.value is None or h.quality == "missing" else "reported",
        )
        for h in hours
        if h.start.astimezone(IST).date() == day
    )


def chart_markers(
    hours: Sequence[Hour],
    day: date,
    inputs: Inputs,
    target: str | None,
    windows: dict[str, EventWindow],
    fixed_ids: Sequence[str],
    ranking: Ranking | None,
) -> Markers:
    """Windows, fixed events and axis ticks for the chart, all from inputs and the ranking."""
    baseline = None
    if target is not None and target in windows:
        baseline = _mark(*to_window(day, windows[target]))
    best = None
    if ranking is not None and ranking.state == "ranked" and ranking.best is not None:
        best = _mark(ranking.best.start, ranking.best.end)
    span = inputs.allowed_span
    allowed = _mark(_at(day, span.start), _at(day, span.end)) if span else None
    events = tuple(
        EventMark(
            label_id=i, at=to_window(day, windows[i])[0], label=_hhmm(to_window(day, windows[i])[0])
        )
        for i in fixed_ids
        if i in windows
    )
    reported = [h.value for h in hours if h.value is not None]
    ticks: tuple[Decimal, ...] = ()
    if reported:
        step = registry().dec("chart_axis_step")
        top = (max(reported) / step).to_integral_value(rounding="ROUND_CEILING") * step
        ticks = (Decimal(0), top / 2, top)
    return Markers(
        baseline_window=baseline,
        best_window=best,
        allowed_span=allowed,
        fixed_events=events,
        axis_ticks=ticks,
    )


def _rank(
    series: Sequence[Hour],
    day: date,
    inputs: Inputs,
    target: str | None,
    events: dict[str, Event],
    windows: dict[str, EventWindow],
    fixed_ids: Sequence[str],
    station_state: str,
    order_status: str,
    hours_reason: str,
) -> tuple[Ranking | None, Receipt, tuple[Slot, ...]]:
    """Apply exclusions and fixed events, then rank the flexible event's windows."""
    if target is None or target not in windows or target not in events:
        return (
            None,
            unknown_receipt(
                "outdoor_contact", UNIT, BOUNDARY, "no_flexible_event", ("obs.av.nov",)
            ),
            (),
        )
    baseline = to_window(day, windows[target])
    base_ids = (f"{target}.window",)
    empty = Ranking(
        state="withheld",
        event_id=target,
        reason_id="",
        baseline=None,
        best=None,
        candidates=(),
        not_compared=(),
    )

    def withheld(reason: str) -> tuple[Ranking, Receipt, tuple[Slot, ...]]:
        """An empty ranking with the reason, an unknown contact receipt and no slots."""
        return (
            empty.model_copy(update={"reason_id": reason}),
            unknown_receipt("outdoor_contact", UNIT, BOUNDARY, reason, ("obs.av.nov",)),
            (),
        )

    if target in fixed_ids:
        base = contact(series, baseline)
        baseline_slot = None
        if base.value is not None:
            same = compare_contact(series, baseline, baseline, base_ids)
            baseline_slot = same.baseline_slot
        ranking = empty.model_copy(update={"state": "fixed", "reason_id": "event_fixed"})
        return (
            ranking,
            unknown_receipt(
                "outdoor_contact",
                UNIT,
                BOUNDARY,
                "event_fixed",
                ("obs.av.nov",),
                state="blocked",
                baseline_slot=baseline_slot,
            ),
            (),
        )
    if station_state != "matched":
        return withheld(f"station_{station_state}")
    if events[target].activity == "strenuous" and order_status in (
        "stage_active",
        "transition_unverified",
    ):
        return withheld("activity_limit")
    if not series:
        return withheld(hours_reason)
    span = inputs.allowed_span
    if span is None:
        return withheld("no_span")
    fixed_windows = [to_window(day, windows[i]) for i in fixed_ids if i in windows]
    ranking = rank_windows(
        series,
        target,
        baseline,
        _at(day, span.start),
        _at(day, span.end),
        inputs.constraint,
        fixed_windows,
    )
    if ranking.state != "ranked" or ranking.best is None:
        reason = ranking.reason_id
        return (
            ranking,
            unknown_receipt("outdoor_contact", UNIT, BOUNDARY, reason, ("obs.av.nov",)),
            (),
        )
    best: Window = (ranking.best.start, ranking.best.end)
    receipt = compare_contact(series, baseline, best, base_ids)
    extra = (
        window_slot("window.best", best, base_ids, series),
        window_slot("window.baseline", baseline, base_ids, series),
    )
    return ranking, receipt, extra


def _collect_slots(receipts: Sequence[Receipt], extra: Sequence[Slot]) -> tuple[Slot, ...]:
    """Every slot a plan can display, unique by ID, receipts first."""
    found: dict[str, Slot] = {}
    for receipt in receipts:
        for slot in (
            receipt.baseline_slot,
            receipt.alternative_slot,
            receipt.delta_slot,
            receipt.low_slot,
            receipt.high_slot,
        ):
            if slot is not None:
                found.setdefault(slot.id, slot)
    for slot in extra:
        found.setdefault(slot.id, slot)
    return tuple(found.values())


@lru_cache(maxsize=1)
def replay_plan() -> Plan:
    """The public reference plan served by `GET /v1/replay` (pure, so computed once)."""
    return build_plan(demo_request())


__all__ = ["Context", "build_plan", "demo_request", "pin_event", "rebuild", "replay_plan"]
