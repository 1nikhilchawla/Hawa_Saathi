"""Planner tests: precedence, fixed events (R20), ₹0 action (R21), activity (R12), windows (R11),
safety pre-emption with spies (R09, R17), station matching (R03) and the demo script."""

from __future__ import annotations

from decimal import Decimal

import pytest

import app.planner as planner
from app.models import Constraint, Event, EventWindow, PlanRequest
from app.planner import build_plan, demo_request, match_coordinates, rebuild, replay_plan


def receipt(plan, metric):
    return next(r for r in plan.receipts if r.metric == metric)


def with_profile(request: PlanRequest, **changes) -> PlanRequest:
    return request.model_copy(update={"profile": request.profile.model_copy(update=changes)})


def danger(request: PlanRequest, **flags) -> PlanRequest:
    safety = request.profile.safety.model_copy(update=flags)
    return with_profile(request, safety=safety)


def test_demo_30_second_script() -> None:
    plan = replay_plan()
    assert plan.ranking.best.label == "12:00–12:30"
    contact = receipt(plan, "outdoor_contact")
    assert (contact.baseline_slot.display, contact.alternative_slot.display) == ("119.5", "94.0")
    assert contact.delta_slot.display == "25.5"
    assert receipt(plan, "errand_direct_pm25").delta_slot.display == "0"
    assert receipt(plan, "trip_direct_pm25").delta_slot.display == "0.014–0.021"
    assert {n.label for n in plan.ranking.not_compared} >= {"11:00–11:30"}
    request, later = rebuild(demo_request(), constraint=Constraint(kind="not_before", time="14:00"))
    assert later.ranking.best.label == "14:00–14:30"
    assert receipt(later, "outdoor_contact").delta_slot.display == "14.0"
    _, pinned = rebuild(request, pin="errand")
    blocked = receipt(pinned, "outdoor_contact")
    assert blocked.state == "blocked"
    assert blocked.reason_id == "event_fixed"
    assert blocked.delta_slot is None
    assert blocked.baseline_slot.display == "119.5"
    assert "move_errand" not in pinned.action_ids
    assert pinned.free_action_id == "free.skip_incense"
    assert pinned.revision == 2


def test_car_still_went_toggle_gives_zero_grams() -> None:
    request = demo_request()
    trip = request.inputs.trip.model_copy(update={"original_runs": True})
    plan = build_plan(
        request.model_copy(update={"inputs": request.inputs.model_copy(update={"trip": trip})})
    )
    assert receipt(plan, "trip_direct_pm25").delta_slot.display == "0"
    assert "commute.shared_ride" not in plan.action_ids


def test_pickup_stays_fixed_through_every_replan() -> None:
    request = demo_request()
    for change in ({"constraint": Constraint(kind="not_before", time="14:00")}, {"pin": "errand"}):
        request, plan = rebuild(request, **change)
        assert "pickup" in plan.fixed_events
        assert "keep_fixed.pickup" in plan.action_ids


def test_r20_shift_stays_fixed_and_blocks_overlapping_windows() -> None:
    request = demo_request()
    profile = request.profile.model_copy(
        update={"fixed": (*request.profile.fixed, Event(id="shift", kind="shift"))}
    )
    inputs = request.inputs.model_copy(
        update={
            "event_windows": (
                *request.inputs.event_windows,
                EventWindow(event="shift", start="12:00", duration_min=180),
            )
        }
    )
    plan = build_plan(request.model_copy(update={"profile": profile, "inputs": inputs}))
    assert "shift" in plan.fixed_events
    assert all(
        c.end <= c.start.replace(hour=12) or c.start.hour >= 15 for c in plan.ranking.candidates
    )
    assert any(n.reason == "fixed_event" for n in plan.ranking.not_compared)
    assert plan.ranking.best.label != "12:00–12:30"


def test_r21_zero_budget_single_room_gets_free_action_without_purchase() -> None:
    plan = replay_plan()
    assert plan.free_action_id == "free.skip_incense"
    assert not any("buy" in a or "purchase" in a or "spare_room" in a for a in plan.action_ids)
    free = receipt(plan, "free_action")
    assert free.state == "unknown"
    assert free.reason_id == "action_unconfirmed"


def test_r12_lower_window_never_unlocks_strenuous_activity_on_stage_iii_day() -> None:
    request = demo_request()
    profile = request.profile.model_copy(
        update={"flexible": (Event(id="errand", kind="errand", activity="strenuous"),)}
    )
    plan = build_plan(request.model_copy(update={"profile": profile}))
    assert plan.order.status == "stage_active"
    assert plan.ranking.state == "withheld"
    assert plan.ranking.reason_id == "activity_limit"
    assert plan.ranking.best is None
    assert "activity_limit" in plan.action_ids
    assert "move_errand" not in plan.action_ids


def test_r11_no_open_window_advice_and_combustion_preempts() -> None:
    plan = replay_plan()
    assert "window_advice_withheld" in plan.action_ids
    assert not any("open_window" in a for a in plan.action_ids)
    burning = build_plan(danger(demo_request(), burning_now="charcoal"))
    assert burning.safety == "emergency"
    assert not any("window" in a for a in burning.action_ids)


@pytest.mark.parametrize(
    "flags",
    [
        {"burning_now": "charcoal"},
        {"burning_now": "kerosene"},
        {"blue_lips": True},
        {"suspected_co": True},
    ],
)
def test_r09_r17_danger_runs_no_ranking_or_calculator(monkeypatch, flags) -> None:
    calls = []

    def spy(*args, **kwargs):
        calls.append("called")
        raise AssertionError("must not run on danger")

    for name in (
        "rank_windows",
        "compare_contact",
        "size_room",
        "trip_delta",
        "meal_delta",
        "resolve_order",
    ):
        monkeypatch.setattr(planner, name, spy)
    plan = build_plan(danger(demo_request(), **flags))
    # Kerosene with the demo's open ventilation asks about the flue; the rest are emergencies.
    assert plan.safety == ("clarify" if flags == {"burning_now": "kerosene"} else "emergency")
    assert plan.receipts == ()
    assert plan.ranking is None
    assert [s.id for s in plan.slots] == ["help.number"]
    assert plan.slots[0].display == "112"
    assert calls == []


def test_r17_red_flag_without_any_station_data_still_emergency() -> None:
    request = with_profile(danger(demo_request(), child_distress=True), locality="other")
    plan = build_plan(request)
    assert plan.safety == "emergency"
    assert plan.action_ids == ("help.severe",)


def test_clarify_withholds_ranking_and_asks_one_question() -> None:
    plan = build_plan(danger(demo_request(), burning_now="unknown"))
    assert plan.safety == "clarify"
    assert plan.action_ids == ("clarify.q_burning_now",)
    assert plan.ranking is None


def test_r03_unmapped_locality_is_never_silently_anand_vihar() -> None:
    plan = build_plan(with_profile(demo_request(), locality="other"))
    assert plan.station_state == "unmapped"
    assert plan.matched_station is None
    assert plan.ranking.state == "withheld"
    assert receipt(plan, "outdoor_contact").state == "unknown"


def test_r03_station_ten_km_or_more_is_flagged_distant() -> None:
    station, state = match_coordinates(Decimal("28.5921"), Decimal("77.0460"))
    assert state == "distant"
    assert station.distance_km >= 10
    near, near_state = match_coordinates(Decimal("28.6468"), Decimal("77.3160"))
    assert near_state == "matched"
    assert near.distance_km < 1


def test_missing_groups_are_unknown_never_zero() -> None:
    request = demo_request()
    inputs = request.inputs.model_copy(update={"trip": None, "meal": None, "room": None})
    plan = build_plan(request.model_copy(update={"inputs": inputs}))
    for metric in ("trip_direct_pm25", "meal_direct_pm25", "smoke_cadr"):
        r = receipt(plan, metric)
        assert r.state == "unknown"
        assert r.reason_id == "estimate_unavailable"
        assert r.delta_slot is None


def test_backup_demo_eleven_oclock_errand_cannot_be_compared() -> None:
    request = demo_request()
    windows = tuple(
        EventWindow(event=w.event, start="11:00", duration_min=w.duration_min)
        if w.event == "errand"
        else w
        for w in request.inputs.event_windows
    )
    plan = build_plan(
        request.model_copy(
            update={"inputs": request.inputs.model_copy(update={"event_windows": windows})}
        )
    )
    assert plan.ranking.state == "no_clear_comparison"
    assert plan.ranking.reason_id == "baseline_unknown"
    assert receipt(plan, "outdoor_contact").state == "unknown"


def test_every_displayed_slot_has_unit_source_and_evidence_label() -> None:
    plan = replay_plan()
    evidence = {
        "archived observation",
        "forecast",
        "user-reported",
        "study-based scenario",
        "simulated",
    }
    for slot in plan.slots:
        assert slot.unit
        assert slot.source_id in plan.source_ids or slot.source_id in {"input.demo", "help.india"}
        assert slot.evidence_kind in evidence


def test_replay_plan_is_deterministic() -> None:
    first = build_plan(demo_request()).model_dump_json()
    assert first == build_plan(demo_request()).model_dump_json()


def test_series_matches_archive_csv_and_markers_match_ranking(archive) -> None:
    plan = replay_plan()
    assert len(plan.series) == 24
    assert sum(point.value is not None for point in plan.series) == 23
    missing = [p for p in plan.series if p.status == "missing"]
    assert [(p.label, p.value) for p in missing] == [("11:00–12:00", None)]
    assert [p.value for p in plan.series] == [h.value for h in archive]
    assert [p.start for p in plan.series] == [h.start for h in archive]
    assert (plan.series_source_id, plan.series_evidence) == ("obs.av.nov", "archived observation")
    markers = plan.markers
    assert (markers.best_window.start, markers.best_window.end) == (
        plan.ranking.best.start,
        plan.ranking.best.end,
    )
    assert markers.best_window.label == "12:00–12:30"
    assert markers.baseline_window.label == "08:00–08:30"
    assert markers.allowed_span.label == "08:00–15:00"
    assert [(e.label_id, e.label) for e in markers.fixed_events] == [("pickup", "15:30")]
    assert markers.axis_ticks[-1] >= max(p.value for p in plan.series if p.value is not None)


def test_series_is_empty_on_danger() -> None:
    plan = build_plan(danger(demo_request(), burning_now="charcoal"))
    assert plan.series == ()
    assert plan.markers is None


def test_lifestyle_fields_change_the_plan() -> None:
    base = build_plan(demo_request())
    assert {"cook.lpg", "cook.single_room_smoke", "room.info_only"} <= set(base.action_ids)
    vulnerable = build_plan(with_profile(demo_request(), risk_group="vulnerable"))
    assert "care.vulnerable_short_outdoors" in vulnerable.action_ids
    assert vulnerable.action_ids != base.action_ids
    lpg_home = build_plan(with_profile(demo_request(), current_fuel="lpg", room="multiple"))
    assert "cook.already_clean" in lpg_home.action_ids
    assert "cook.lpg" not in lpg_home.action_ids
    assert "cook.single_room_smoke" not in lpg_home.action_ids
    flexible = build_plan(with_profile(demo_request(), budget="flexible"))
    assert "room.size_info" in flexible.action_ids
    assert "room.info_only" not in flexible.action_ids
    variants = {
        build_plan(with_profile(demo_request(), **change)).action_ids
        for change in (
            {},
            {"risk_group": "vulnerable"},
            {"current_fuel": "lpg"},
            {"budget": "flexible"},
            {"room": "multiple"},
        )
    }
    assert len(variants) == 5
