"""Calculator tests C01–C06 with oracle values, Hypothesis properties, and R22, R34, R35."""

from __future__ import annotations

import json
from datetime import timedelta
from decimal import Decimal

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.calculators import CalculatorError, render_range_slot, render_slot
from app.calculators.emissions import meal_delta, retime_delta, trip_delta
from app.calculators.exposure import compare_contact, contact, rank_windows
from app.calculators.indoor import size_room
from app.config import registry
from app.models import Constraint, FuelUse, PlanRequest, TripLeg
from app.planner import build_plan, demo_request
from tests.conftest import ist, make_hours

D = Decimal


def w(a: str, b: str):
    return ist(a), ist(b)


def leg(**kw) -> TripLeg:
    base = {
        "event_id": "trip.a",
        "vehicle": "car",
        "bs": "BS-VI",
        "fuel": "diesel",
        "original_runs": False,
        "km": (D("4"), D("6")),
        "detour_km": (D("0"), D("0")),
        "km_evidence": "simulated",
    }
    return TripLeg(**{**base, **kw})


# ---------------------------------------------------------------- C01 exposure


def test_c01_oracle_errand_contact(archive) -> None:
    receipt = compare_contact(archive, w("08:00", "08:30"), w("14:00", "14:30"))
    assert receipt.state == "estimated"
    assert receipt.unit == "µg·h/m³"
    assert receipt.baseline_slot.value == "119.5"
    assert receipt.alternative_slot.value == "105.5"
    assert receipt.delta_slot.display == "14.0"
    assert receipt.delta_slot.direction == "less"
    assert receipt.delta_slot.source_id == "obs.av.nov"
    assert receipt.evidence_kind == "study-based scenario"
    assert receipt.period == "2026-11-12 08:00–08:30 vs 14:00–14:30 IST"


def test_c01_missing_hour_is_unknown_not_zero(archive) -> None:
    for window in (w("11:00", "11:30"), w("10:45", "11:15"), w("11:45", "12:15")):
        receipt = compare_contact(archive, w("08:00", "08:30"), window)
        assert receipt.state == "unknown"
        assert receipt.reason_id == "missing_hour"
        assert receipt.delta_slot is None


def test_c01_zero_concentration_gives_known_zero_contact() -> None:
    hours = make_hours(["0", "0"])
    assert contact(hours, w("00:15", "01:15")).value == D(0)


def test_c01_identical_windows_are_a_known_zero(archive) -> None:
    receipt = compare_contact(archive, w("08:00", "08:30"), w("08:00", "08:30"))
    assert receipt.state == "known_zero"
    assert receipt.delta_slot.display == "0"
    assert receipt.delta_slot.direction == "same"


def test_c01_symmetric_reversal(archive) -> None:
    ab = compare_contact(archive, w("08:00", "08:30"), w("14:00", "14:30"))
    ba = compare_contact(archive, w("14:00", "14:30"), w("08:00", "08:30"))
    assert D(ab.delta_slot.value) == -D(ba.delta_slot.value)
    assert ba.delta_slot.direction == "more"


@pytest.mark.parametrize(
    "bad",
    [
        (ist("09:00"), ist("08:00")),
        (ist("08:00").replace(tzinfo=None), ist("08:30").replace(tzinfo=None)),
    ],
)
def test_c01_invalid_windows_are_rejected(archive, bad) -> None:
    with pytest.raises(CalculatorError):
        contact(archive, bad)


values = st.lists(st.decimals(min_value=0, max_value=999, places=2), min_size=4, max_size=4)


@settings(max_examples=80, deadline=None)
@given(vals=values, start=st.integers(0, 120), cut=st.integers(1, 59), length=st.integers(60, 119))
def test_c01_property_subdivision_is_additive(vals, start, cut, length) -> None:
    hours = make_hours([str(v) for v in vals])
    a = ist("00:00") + timedelta(minutes=start)
    b = a + timedelta(minutes=cut)
    c = a + timedelta(minutes=length)
    whole = contact(hours, (a, c)).value
    parts = contact(hours, (a, b)).value + contact(hours, (b, c)).value
    # Equal up to Decimal context precision (division by 60 is not always exact).
    assert abs(whole - parts) < Decimal("1e-20")


# ---------------------------------------------------------------- C02 car


def test_c02_oracle_cancelled_bsvi_leg() -> None:
    receipt = trip_delta([leg()])
    assert receipt.state == "estimated"
    assert receipt.reason_id == "trip_saved"
    assert receipt.delta_slot.display == "0.014–0.021"
    assert receipt.delta_slot.value == "0.01376/0.02064"
    assert receipt.delta_slot.unit == "g PM2.5"
    assert receipt.delta_slot.direction == "less"
    assert receipt.source_ids == ("ef.car",)


@settings(max_examples=60, deadline=None)
@given(km=st.decimals(min_value=0, max_value=200, places=2), k=st.integers(1, 9))
def test_c02_property_grams_scale_with_distance(km, k) -> None:
    one = trip_delta([leg(km=(km, km))])
    many = trip_delta([leg(km=(km * k, km * k))])
    assert D(many.high_slot.value) == D(one.high_slot.value) * k


def test_c02_detour_larger_than_saving_is_extra_emitted() -> None:
    receipt = trip_delta([leg(km=(D("1"), D("1")), detour_km=(D("3"), D("3")))])
    assert receipt.reason_id == "extra_emitted"
    assert receipt.delta_slot.direction == "more"
    assert receipt.delta_slot.display == "0.007"


def test_c02_unmatched_vehicle_shows_km_and_grams_unknown() -> None:
    receipt = trip_delta([leg(vehicle="two_wheeler", fuel="petrol", bs="BS-IV")])
    assert receipt.state == "unknown"
    assert receipt.reason_id == "grams_unknown"
    assert receipt.baseline_slot.display == "4.0–6.0"
    assert receipt.baseline_slot.unit == "vehicle-km"


def test_c02_reversed_distance_is_rejected() -> None:
    with pytest.raises(CalculatorError):
        trip_delta([leg(km=(D("6"), D("4")))])


# ---------------------------------------------------------------- R34 car rules


def test_r34_car_still_ran_is_zero_grams() -> None:
    receipt = trip_delta([leg(original_runs=True)])
    assert receipt.state == "known_zero"
    assert receipt.reason_id == "trip_ran"
    assert receipt.delta_slot.display == "0"
    assert receipt.baseline_slot.display == "0"


def test_r34_detour_is_subtracted_conservatively() -> None:
    receipt = trip_delta([leg(detour_km=(D("1"), D("2")))])
    # [4 − 2, 6 − 1] vehicle-km
    assert receipt.baseline_slot.value == "2/5"


def test_r34_duplicate_event_counts_once_and_conflicts_fail() -> None:
    assert trip_delta([leg(), leg()]).delta_slot.value == trip_delta([leg()]).delta_slot.value
    with pytest.raises(CalculatorError):
        trip_delta([leg(), leg(km=(D("5"), D("7")))])


def test_r34_same_walk_moved_is_known_zero_and_car_retime_is_not_zero() -> None:
    walk = retime_delta("walk")
    assert walk.state == "known_zero"
    assert walk.reason_id == "same_walk"
    assert walk.delta_slot.display == "0"
    assert walk.boundary == "boundary.errand"
    car = retime_delta("vehicle")
    assert car.boundary == "boundary.trip"
    assert car.state == "unknown"
    assert car.reason_id == "same_direct_exhaust"


# ---------------------------------------------------------------- C03 meal


def fuel(f: str, s: str, kg: str) -> FuelUse:
    return FuelUse(fuel=f, stove=s, kg=D(kg))


def test_c03_oracle_meal_swap() -> None:
    receipt = meal_delta([fuel("solid", "traditional", "1.00")], [fuel("lpg", "lpg", "0.20")], True)
    assert receipt.delta_slot.display == "7.74"
    assert receipt.low_slot.display == "2.86"
    assert receipt.high_slot.display == "12.50"
    assert receipt.range_kind == "mean±1 SD clipped at 0"
    assert receipt.source_ids == ("ef.meal",)


def test_c03_registry_ranges_are_mean_plus_minus_sd_clipped() -> None:
    reg = registry()
    for mean, sd in (("tsf_baseline_pm", "tsf_baseline_sd"), ("lpg_cook_pm", "lpg_cook_sd")):
        lo, hi = reg.entry(mean).range
        assert lo == max(D(0), reg.dec(mean) - reg.dec(sd))
        assert hi == reg.dec(mean) + reg.dec(sd)


def test_c03_same_category_cancels() -> None:
    same = [fuel("solid", "traditional", "0.7"), fuel("lpg", "lpg", "0.1")]
    receipt = meal_delta(same, same, True)
    assert receipt.state == "known_zero"
    assert receipt.delta_slot.display == "0"
    assert receipt.low_slot.display == "0"
    assert receipt.high_slot.display == "0"


def test_c03_stove_mismatch_and_non_equivalent_meal_are_unknown() -> None:
    mismatch = meal_delta([fuel("solid", "lpg", "1")], [fuel("lpg", "lpg", "0.2")], True)
    assert mismatch.state == "unknown"
    assert mismatch.reason_id == "factor_unmatched"
    unequal = meal_delta([fuel("solid", "traditional", "1")], [fuel("lpg", "lpg", "0.2")], False)
    assert unequal.reason_id == "not_equivalent"


def test_r22_stove_stacking_sums_biomass_in_both_scenarios() -> None:
    before = [fuel("solid", "traditional", "1.0")]
    after = [fuel("solid", "traditional", "0.5"), fuel("lpg", "lpg", "0.2")]
    receipt = meal_delta(before, after, True)
    # 0.5 kg solid fuel avoided at 8.1 minus 0.2 kg LPG added at 1.8
    assert D(receipt.delta_slot.value) == D("0.5") * D("8.1") - D("0.2") * D("1.8")
    assert receipt.low_slot.value == str(D("0.5") * D("3.7") - D("0.2") * D("4.2"))


# ---------------------------------------------------------------- C04 room


def test_c04_oracle_room_sizer() -> None:
    receipt = size_room(D("4"), D("3"), D("2.5"))
    assert receipt.baseline_slot.display == "30"
    assert receipt.baseline_slot.unit == "m³"
    assert receipt.delta_slot.display == "150"
    assert receipt.delta_slot.unit == "m³/h"
    assert "%" not in receipt.unit


@settings(max_examples=60, deadline=None)
@given(
    a=st.decimals(min_value="0.5", max_value=20, places=1),
    b=st.decimals(min_value="0.5", max_value=20, places=1),
)
def test_c04_property_cadr_grows_with_volume(a, b) -> None:
    small = size_room(a, D(3), D("2.5"))
    large = size_room(a + b, D(3), D("2.5"))
    assert D(large.delta_slot.value) > D(small.delta_slot.value)


@pytest.mark.parametrize("dims", [("0", "3", "2.5"), ("-4", "3", "2.5"), ("4", "3", "0")])
def test_c04_invalid_dimensions_are_rejected(dims) -> None:
    with pytest.raises(CalculatorError):
        size_room(*(D(x) for x in dims))


# ---------------------------------------------------------------- C05 ranking


def rank(archive, constraint=None):
    return rank_windows(
        archive, "errand", w("08:00", "08:30"), ist("08:00"), ist("15:00"), constraint
    )


def test_c05_oracle_best_window(archive) -> None:
    ranking = rank(archive)
    assert ranking.state == "ranked"
    assert ranking.best.label == "12:00–12:30"
    assert ranking.best.contact == D("94.0")
    assert ranking.baseline.contact == D("119.5")
    assert ranking.baseline.contact - ranking.best.contact == D("25.5")


def test_c05_constraint_only_after_14(archive) -> None:
    ranking = rank(archive, Constraint(kind="not_before", time="14:00"))
    assert ranking.best.label == "14:00–14:30"
    assert ranking.baseline.contact - ranking.best.contact == D("14.0")
    assert all(c.start >= ist("14:00") for c in ranking.candidates)


def test_c05_windows_touching_missing_hour_are_not_compared(archive) -> None:
    ranking = rank(archive)
    skipped = {n.label for n in ranking.not_compared if n.reason == "no_reading"}
    assert skipped == {"10:45–11:15", "11:00–11:30", "11:15–11:45", "11:30–12:00", "11:45–12:15"}
    assert not any(ist("10:45") <= c.start <= ist("11:45") for c in ranking.candidates)


def test_c05_tie_goes_to_earliest_start(archive) -> None:
    ranking = rank(archive)
    ties = [c for c in ranking.candidates if c.contact == ranking.best.contact]
    assert len(ties) >= 2
    assert ranking.best.start == min(c.start for c in ties)


@settings(max_examples=40, deadline=None)
@given(vals=st.lists(st.decimals(min_value=1, max_value=500, places=1), min_size=8, max_size=8))
def test_c05_property_best_is_minimum_of_candidates(vals) -> None:
    hours = make_hours([str(v) for v in vals])
    ranking = rank_windows(hours, "e", w("00:00", "00:30"), ist("00:00"), ist("08:00"))
    assert ranking.candidates
    lowest = min(c.contact for c in ranking.candidates)
    if ranking.best is not None:
        assert ranking.best.contact == lowest


# ---------------------------------------------------------------- R35 neutral wording


def test_r35_tie_or_adverse_result_gives_no_better_claim() -> None:
    flat = make_hours(["100"] * 8)
    tie = rank_windows(flat, "e", w("00:00", "00:30"), ist("00:00"), ist("08:00"))
    assert tie.state == "no_clear_comparison"
    assert tie.best is None
    rising = make_hours(["10", "20", "30", "40"])
    adverse = rank_windows(rising, "e", w("00:00", "00:30"), ist("00:00"), ist("04:00"))
    assert adverse.state == "no_clear_comparison"
    assert adverse.reason_id == "baseline_not_worse"


def test_r35_sign_crossing_range_has_no_direction() -> None:
    receipt = trip_delta([leg(km=(D("1"), D("5")), detour_km=(D("0"), D("2")))])
    assert receipt.reason_id == "sign_crossing"
    assert receipt.delta_slot.direction == "none"
    assert receipt.delta_slot.display.startswith("−")


def test_render_slot_rounds_half_up_only_at_display() -> None:
    slot = render_slot(
        slot_id="x",
        value=D("2.865"),
        unit="g",
        rounding="round_meal",
        source_id="ef.meal",
        evidence_kind="study-based scenario",
        input_ids=(),
        uncertainty="unc.none",
    )
    assert slot.display == "2.87"
    assert slot.value == "2.865"
    ranged = render_range_slot(
        slot_id="r",
        lo=D("0.0205"),
        hi=D("0.0215"),
        unit="g",
        rounding="round_trip",
        source_id="ef.car",
        evidence_kind="study-based scenario",
        input_ids=(),
        uncertainty="unc.none",
    )
    assert ranged.display == "0.021–0.022"


def test_c06_mode_unknown_is_not_zero() -> None:
    """A travel mode nobody entered is never 0 g: it stays unknown, labelled not entered."""
    missing = retime_delta("unknown", input_id="input.user")
    assert missing.state == "unknown"
    assert missing.delta_slot is None
    assert missing.reason_id == "mode_not_entered"
    assert missing.evidence_kind == "user-reported"
    cycle = retime_delta("cycle", input_id="input.user")
    assert cycle.state == "known_zero"
    assert cycle.reason_id == "same_cycle"
    for vehicle in ("auto", "bus", "car", "shared"):
        receipt = retime_delta(vehicle)
        assert receipt.state == "unknown"
        assert receipt.reason_id == "same_direct_exhaust"
    body = json.loads(demo_request().model_dump_json())
    body["inputs"]["origin"] = "user"
    for event in body["profile"]["flexible"]:
        event["mode"] = "unknown"
    plan = build_plan(PlanRequest.model_validate_json(json.dumps(body)))
    errand = next(r for r in plan.receipts if r.metric == "errand_direct_pm25")
    assert errand.state == "unknown"
    assert errand.delta_slot is None
    assert errand.reason_id == "mode_not_entered"
