"""Direct PM2.5 grams released: a cancelled vehicle leg and a same-meal fuel swap.

Scope is direct exhaust or in-use cooking emission only, from the cited factor tables. No CO₂e,
no city-AQI effect and no health benefit is implied by these grams.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from decimal import Decimal

from app.calculators import (
    CALC_VERSION,
    DEMO_INPUT,
    CalculatorError,
    check_finite_nonnegative,
    check_range,
    input_evidence,
    render_range_slot,
    render_slot,
    unknown_receipt,
)
from app.config import registry
from app.models import EvidenceKind, FuelUse, Receipt, ReceiptState, Slot, TripLeg

GRAMS = "g PM2.5"
TRIP_BOUNDARY = "boundary.trip"
ERRAND_BOUNDARY = "boundary.errand"
MEAL_BOUNDARY = "boundary.meal"
# (vehicle, emission standard, fuel) -> registry factor name; values live in the registry.
TRIP_FACTORS: Mapping[tuple[str, str, str], str] = {
    ("car", "BS-VI", "diesel"): "car_bsvi_diesel_pm"
}
# (fuel, stove) -> registry factor name.
MEAL_FACTORS: Mapping[tuple[str, str], str] = {
    ("solid", "traditional"): "tsf_baseline_pm",
    ("lpg", "lpg"): "lpg_cook_pm",
}


def dedupe_legs(legs: Sequence[TripLeg]) -> tuple[TripLeg, ...]:
    """Count each physical leg (event_id) once.

    Raises:
        CalculatorError: if two submissions share an event_id but disagree.
    """
    seen: dict[str, TripLeg] = {}
    for leg in legs:
        prior = seen.get(leg.event_id)
        if prior is not None and prior != leg:
            raise CalculatorError(f"conflicting duplicate for {leg.event_id}")
        seen[leg.event_id] = leg
    return tuple(seen.values())


def net_km(leg: TripLeg) -> tuple[Decimal, Decimal]:
    """Cancelled minus detour vehicle-km, by conservative interval subtraction.

    A car that still ran cancels 0 km. Result is
    [cancelled_lo − detour_hi, cancelled_hi − detour_lo].

    Raises:
        CalculatorError: for negative or reversed distance ranges.
    """
    check_range(leg.km[0], leg.km[1], "distance")
    check_range(leg.detour_km[0], leg.detour_km[1], "detour")
    cancelled = (Decimal(0), Decimal(0)) if leg.original_runs else leg.km
    return cancelled[0] - leg.detour_km[1], cancelled[1] - leg.detour_km[0]


def trip_delta(legs: Sequence[TripLeg]) -> Receipt:
    """Direct tailpipe PM2.5 avoided (positive) or extra emitted (negative) by replacing legs.

    Raises:
        CalculatorError: for conflicting duplicates or invalid distances.
    """
    unique = dedupe_legs(legs)
    if not unique:
        return unknown_receipt(
            "trip_direct_pm25", GRAMS, TRIP_BOUNDARY, "estimate_unavailable", ("ef.car",)
        )
    lo_km, hi_km = Decimal(0), Decimal(0)
    lo_g, hi_g = Decimal(0), Decimal(0)
    unmatched = False
    for leg in unique:
        km = net_km(leg)
        lo_km, hi_km = lo_km + km[0], hi_km + km[1]
        factor_name = TRIP_FACTORS.get((leg.vehicle, leg.bs, leg.fuel))
        if factor_name is None:
            unmatched = True
            continue
        factor = registry().dec(factor_name)
        lo_g, hi_g = lo_g + factor * km[0], hi_g + factor * km[1]
    input_ids = tuple(dict.fromkeys(i for leg in unique for i in _leg_inputs(leg)))
    evidence: EvidenceKind = (
        "user-reported"
        if any(leg.km_evidence == "user-reported" for leg in unique)
        else "simulated"
    )
    km_slot = render_range_slot(
        slot_id="trip.km",
        lo=lo_km,
        hi=hi_km,
        unit="vehicle-km",
        rounding="round_distance",
        source_id="input.demo" if evidence == "simulated" else "input.user",
        evidence_kind=evidence,
        input_ids=input_ids,
        uncertainty="unc.distance_range",
    )
    if unmatched:
        return unknown_receipt(
            "trip_direct_pm25",
            GRAMS,
            TRIP_BOUNDARY,
            "grams_unknown",
            ("ef.car",),
            baseline_slot=km_slot,
        )

    def grams(slot_id: str, value: Decimal) -> Slot:
        """A trip-receipt slot in grams, rounded and sourced to the car emission factor."""
        return render_slot(
            slot_id=slot_id,
            value=value,
            unit=GRAMS,
            rounding="round_trip",
            source_id="ef.car",
            evidence_kind="study-based scenario",
            input_ids=input_ids,
            uncertainty="unc.factor_point",
            signed_delta=True,
            magnitude=True,
        )

    delta = render_range_slot(
        slot_id="trip.delta",
        lo=lo_g,
        hi=hi_g,
        unit=GRAMS,
        rounding="round_trip",
        source_id="ef.car",
        evidence_kind="study-based scenario",
        input_ids=input_ids,
        uncertainty="unc.factor_point",
    )
    state: ReceiptState
    reason: str
    if lo_g == hi_g == 0:
        state, reason = (
            "known_zero",
            "trip_ran" if all(x.original_runs for x in unique) else "no_change",
        )
    elif hi_g < 0:
        state, reason = "estimated", "extra_emitted"
    elif lo_g < 0:
        state, reason = "estimated", "sign_crossing"
    else:
        state, reason = "estimated", "trip_saved"
    return Receipt(
        metric="trip_direct_pm25",
        state=state,
        unit=GRAMS,
        boundary=TRIP_BOUNDARY,
        period=None,
        baseline_slot=km_slot,
        alternative_slot=None,
        delta_slot=delta,
        low_slot=grams("trip.low", lo_g),
        high_slot=grams("trip.high", hi_g),
        range_kind="distance range (input)" if lo_km != hi_km else None,
        reason_id=reason,
        source_ids=("ef.car",),
        input_ids=input_ids,
        calc_version=CALC_VERSION,
        evidence_kind="study-based scenario",
    )


def _leg_inputs(leg: TripLeg) -> tuple[str, ...]:
    """Input IDs for one leg."""
    return (leg.event_id, "input.demo" if leg.km_evidence == "simulated" else "input.user")


def _category_kg(uses: Sequence[FuelUse]) -> dict[str, Decimal] | None:
    """Sum kg per factor category; None if any fuel/stove pair has no matching factor.

    Raises:
        CalculatorError: for negative masses.
    """
    totals: dict[str, Decimal] = {}
    for use in uses:
        check_finite_nonnegative(use.kg, "fuel mass")
        name = MEAL_FACTORS.get((use.fuel, use.stove))
        if name is None:
            return None
        totals[name] = totals.get(name, Decimal(0)) + use.kg
    return totals


def meal_delta(
    before: Sequence[FuelUse],
    after: Sequence[FuelUse],
    equivalent: bool,
    *,
    input_id: str = DEMO_INPUT,
) -> Receipt:
    """Direct in-use PM2.5 grams avoided by an equivalent meal on different fuels.

    Every fuel actually burned is summed in both scenarios (stove stacking), and each category
    uses the same factor in both, so a retained fuel cancels. Sensitivity uses the registry's
    low/high factor, reversing endpoints for negative coefficients.

    Raises:
        CalculatorError: for negative masses.
    """
    sources = ("ef.meal",)
    if not equivalent:
        return unknown_receipt("meal_direct_pm25", GRAMS, MEAL_BOUNDARY, "not_equivalent", sources)
    base, alt = _category_kg(before), _category_kg(after)
    if base is None or alt is None:
        return unknown_receipt(
            "meal_direct_pm25", GRAMS, MEAL_BOUNDARY, "factor_unmatched", sources
        )
    central = low = high = Decimal(0)
    for name in sorted(set(base) | set(alt)):
        change = base.get(name, Decimal(0)) - alt.get(name, Decimal(0))
        entry = registry().entry(name)
        if entry.range is None:
            raise CalculatorError(f"{name} needs a sensitivity range")
        mean = registry().dec(name)
        lo_f, hi_f = entry.range
        central += change * mean
        low += change * (lo_f if change >= 0 else hi_f)
        high += change * (hi_f if change >= 0 else lo_f)
    inputs = (input_id,)

    def slot(slot_id: str, value: Decimal) -> Slot:
        """A meal-receipt slot in grams, rounded and sourced to the cooking factor."""
        return render_slot(
            slot_id=slot_id,
            value=value,
            unit=GRAMS,
            rounding="round_meal",
            source_id="ef.meal",
            evidence_kind="study-based scenario",
            input_ids=inputs,
            uncertainty="unc.meal_sensitivity",
            signed_delta=True,
            magnitude=True,
        )

    zero = central == low == high == 0
    return Receipt(
        metric="meal_direct_pm25",
        state="known_zero" if zero else "estimated",
        unit=GRAMS,
        boundary=MEAL_BOUNDARY,
        period=None,
        baseline_slot=None,
        alternative_slot=None,
        delta_slot=slot("meal.delta", central),
        low_slot=slot("meal.low", low),
        high_slot=slot("meal.high", high),
        range_kind=registry().entry("tsf_baseline_pm").range_kind,
        reason_id="same_fuels" if zero else "meal_compare",
        source_ids=sources,
        input_ids=inputs,
        calc_version=CALC_VERSION,
        evidence_kind="study-based scenario",
    )


def retime_delta(mode: str, *, input_id: str = DEMO_INPUT) -> Receipt:
    """Direct emissions change from moving a trip in time, by how the family travels.

    Moving the same walk or bicycle ride releases nothing either way: a known zero. Moving a
    vehicle trip keeps the same direct exhaust, reported as its own unknown state, never 0 g.
    A travel mode nobody entered stays unknown ("not entered"), never a zero.
    """
    if mode == "unknown":
        return unknown_receipt(
            "errand_direct_pm25",
            GRAMS,
            ERRAND_BOUNDARY,
            "mode_not_entered",
            (input_id,),
            input_evidence(input_id),
        )
    if mode not in ("walk", "cycle"):
        return unknown_receipt(
            "errand_direct_pm25", GRAMS, TRIP_BOUNDARY, "same_direct_exhaust", ("ef.car",)
        )
    zero = render_slot(
        slot_id="errand.delta",
        value=Decimal(0),
        unit=GRAMS,
        rounding="round_trip",
        source_id=input_id,
        evidence_kind=input_evidence(input_id),
        input_ids=(input_id,),
        uncertainty="unc.none",
        signed_delta=True,
    )
    return Receipt(
        metric="errand_direct_pm25",
        state="known_zero",
        unit=GRAMS,
        boundary=ERRAND_BOUNDARY,
        period=None,
        baseline_slot=None,
        alternative_slot=None,
        delta_slot=zero,
        low_slot=None,
        high_slot=None,
        range_kind=None,
        reason_id="same_walk" if mode == "walk" else "same_cycle",
        source_ids=(input_id,),
        input_ids=(input_id,),
        calc_version=CALC_VERSION,
        evidence_kind=input_evidence(input_id),
    )
