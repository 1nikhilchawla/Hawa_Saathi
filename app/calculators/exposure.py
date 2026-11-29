"""Outdoor station-based concentration-time for errand windows, and the window search.

contact = Σ concentration × overlap_minutes / min_per_hour, in µg·h/m³. This is the outdoor
concentration encountered during a fixed-duration activity at the station, not an inhaled dose,
not daily exposure and not a health benefit. A window touching a missing hour is unknown.
"""

from __future__ import annotations

from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Literal

from app.adapters.archive import hour_id
from app.calculators import CALC_VERSION, CalculatorError, render_slot, text_slot, unknown_receipt
from app.config import registry
from app.models import (
    Constraint,
    EvidenceKind,
    Hour,
    NotCompared,
    Ranking,
    RankingState,
    Receipt,
    Slot,
    WindowScore,
)

UNIT = "µg·h/m³"
BOUNDARY = "boundary.contact"
UNCERTAINTY = "unc.personal_unavailable"

Window = tuple[datetime, datetime]
Reason = Literal["missing_hour", "no_data", "qa_flag"]


@dataclass(frozen=True, slots=True)
class Contact:
    """Contact for one window, or the reason it could not be computed."""

    value: Decimal | None
    reason: Reason | None
    hour_ids: tuple[str, ...]


def label(window: Window) -> str:
    """Return 'HH:MM–HH:MM' in the window's own (IST) offset."""
    return f"{window[0]:%H:%M}–{window[1]:%H:%M}"


def _validate(window: Window) -> None:
    """Reject naive, reversed or sub-minute windows.

    Raises:
        CalculatorError: if the window is invalid.
    """
    start, end = window
    if start.tzinfo is None or end.tzinfo is None:
        raise CalculatorError("window times must be timezone-aware")
    if end <= start:
        raise CalculatorError("window end must be after its start")
    if (end - start) % timedelta(minutes=1):
        raise CalculatorError("windows must be whole minutes")


def contact(hours: Sequence[Hour], window: Window) -> Contact:
    """Compute concentration-time for `window` from half-open hourly intervals.

    Raises:
        CalculatorError: for an invalid window.
    """
    _validate(window)
    start, end = window
    per_hour = registry().dec("min_per_hour")
    total = Decimal(0)
    covered = timedelta(0)
    used: list[str] = []
    for hour in hours:
        lo, hi = max(start, hour.start), min(end, hour.end)
        if hi <= lo:
            continue
        if hour.value is None or hour.quality == "missing":
            return Contact(None, "missing_hour", ())
        if hour.quality != "reported":
            return Contact(None, "qa_flag", ())
        minutes = Decimal((hi - lo) // timedelta(minutes=1))
        total += hour.value * minutes / per_hour
        covered += hi - lo
        used.append(hour_id(hour))
    if covered != end - start:
        return Contact(None, "no_data", ())
    return Contact(total, None, tuple(used))


def compare_contact(
    hours: Sequence[Hour], before: Window, after: Window, input_ids: Sequence[str] = ()
) -> Receipt:
    """Compare the baseline window with an alternative of the same duration.

    The receipt's delta is baseline − alternative; a positive delta means less contact.

    Raises:
        CalculatorError: for invalid windows or unequal durations.
    """
    _validate(before)
    _validate(after)
    if before[1] - before[0] != after[1] - after[0]:
        raise CalculatorError("compared windows must have the same duration")
    period = f"{before[0]:%Y-%m-%d} {label(before)} vs {label(after)} IST"
    base, alt = contact(hours, before), contact(hours, after)
    source, evidence = series_label(hours)
    sources = (source,)
    if base.value is None or alt.value is None:
        reason = base.reason or alt.reason or "no_data"
        return unknown_receipt("outdoor_contact", UNIT, BOUNDARY, reason, sources, period=period)
    ids = tuple(dict.fromkeys((*base.hour_ids, *alt.hour_ids, *input_ids)))

    def slot(slot_id: str, value: Decimal, window: Window | None, delta: bool = False) -> Slot:
        """An outdoor-contact slot for a window, rounded and sourced to the station extract."""
        return render_slot(
            slot_id=slot_id,
            value=value,
            unit=UNIT,
            rounding="round_exposure",
            source_id=source,
            evidence_kind=evidence,
            input_ids=ids,
            uncertainty=UNCERTAINTY,
            period=label(window) if window else period,
            signed_delta=delta,
            magnitude=delta,
        )

    delta = base.value - alt.value
    same_window = before == after
    return Receipt(
        metric="outdoor_contact",
        state="known_zero" if same_window else "estimated",
        unit=UNIT,
        boundary=BOUNDARY,
        period=period,
        baseline_slot=slot("contact.baseline", base.value, before),
        alternative_slot=slot("contact.alternative", alt.value, after),
        delta_slot=slot("contact.delta", delta, None, delta=True),
        low_slot=None,
        high_slot=None,
        range_kind=None,
        reason_id="same_window" if same_window else "compare_contact",
        source_ids=sources,
        input_ids=ids,
        calc_version=CALC_VERSION,
        evidence_kind=evidence,
    )


def series_label(hours: Sequence[Hour]) -> tuple[str, EvidenceKind]:
    """Source and evidence label for a contact estimate built on `hours`.

    A historical contact estimate that assumes an errand is a study-based scenario; one built on
    model samples is a forecast. An empty series defaults to the shipped archive source.
    """
    if hours and all(h.evidence_kind == "forecast" for h in hours):
        return hours[0].source_id, "forecast"
    return (hours[0].source_id if hours else "obs.av.nov"), "study-based scenario"


def apply_constraint(
    allowed_start: datetime, allowed_end: datetime, constraint: Constraint | None
) -> Window:
    """Narrow the allowed span with a family constraint such as 'only after 14:00'."""
    if constraint is None:
        return allowed_start, allowed_end
    hh, mm = (int(x) for x in constraint.time.split(":"))
    moment = allowed_start.replace(hour=hh, minute=mm, second=0, microsecond=0)
    if constraint.kind == "not_before":
        return max(allowed_start, moment), allowed_end
    return allowed_start, min(allowed_end, moment)


def rank_windows(
    hours: Sequence[Hour],
    event_id: str,
    baseline: Window,
    allowed_start: datetime,
    allowed_end: datetime,
    constraint: Constraint | None = None,
    fixed: Sequence[Window] = (),
) -> Ranking:
    """Search every start in `window_step` steps for the lowest-contact window.

    Windows have the baseline's duration and lie inside the (constrained) allowed span. Windows
    touching a missing hour are listed as not compared; windows overlapping a fixed event are
    excluded. Ties go to the earliest start. A best window no lower than the baseline yields
    `no_clear_comparison`, never a 'better' claim.
    """
    _validate(baseline)
    span = apply_constraint(allowed_start, allowed_end, constraint)
    candidates, skipped = _scan(hours, span, baseline[1] - baseline[0], fixed)
    base = contact(hours, baseline)
    base_score = (
        None
        if base.value is None
        else WindowScore(
            start=baseline[0], end=baseline[1], label=label(baseline), contact=base.value
        )
    )
    best = min(candidates, key=lambda c: (c.contact, c.start)) if candidates else None
    state, reason_id = _ranking_state(best, base_score)
    return Ranking(
        state=state,
        event_id=event_id,
        reason_id=reason_id,
        baseline=base_score,
        best=best if state == "ranked" else None,
        candidates=tuple(candidates),
        not_compared=tuple(skipped),
    )


def _scan(
    hours: Sequence[Hour], span: Window, duration: timedelta, fixed: Sequence[Window]
) -> tuple[list[WindowScore], list[NotCompared]]:
    """Score each window of `duration` starting every `window_step` in `span`.

    A window overlapping a fixed event, or touching a missing hour, is listed as not compared.
    """
    step = timedelta(minutes=registry().int("window_step"))
    candidates: list[WindowScore] = []
    skipped: list[NotCompared] = []
    start = span[0]
    while start + duration <= span[1]:
        window = (start, start + duration)
        if any(window[0] < f[1] and f[0] < window[1] for f in fixed):
            skipped.append(
                NotCompared(
                    start=window[0], end=window[1], label=label(window), reason="fixed_event"
                )
            )
        else:
            result = contact(hours, window)
            if result.value is None:
                reason: Literal["no_reading", "no_data"] = (
                    "no_data" if result.reason == "no_data" else "no_reading"
                )
                skipped.append(
                    NotCompared(start=window[0], end=window[1], label=label(window), reason=reason)
                )
            else:
                candidates.append(
                    WindowScore(
                        start=window[0], end=window[1], label=label(window), contact=result.value
                    )
                )
        start += step
    return candidates, skipped


def _ranking_state(
    best: WindowScore | None, base_score: WindowScore | None
) -> tuple[RankingState, str]:
    """A best window counts only when it is lower than a known baseline; never a 'better' guess."""
    if best is None:
        return "no_eligible", "no_eligible_window"
    if base_score is None:
        return "no_clear_comparison", "baseline_unknown"
    if best.contact >= base_score.contact:
        return "no_clear_comparison", "baseline_not_worse"
    return "ranked", "lower_window_found"


def window_slot(
    slot_id: str, window: Window, input_ids: Sequence[str], hours: Sequence[Hour] = ()
) -> Slot:
    """Render a time-window slot such as the best window '12:00–12:30'."""
    return text_slot(
        slot_id=slot_id,
        value=f"{window[0].isoformat()}/{window[1].isoformat()}",
        display=label(window),
        unit="IST",
        fmt="time",
        source_id=series_label(hours)[0],
        evidence_kind=series_label(hours)[1],
        input_ids=input_ids,
        period=f"{window[0]:%Y-%m-%d}",
    )
