"""Deterministic inputs for the explain and notice tasks, and the template clause choices."""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from datetime import date
from typing import Any, cast

from app.adapters.archive import load_archive
from app.adapters.orders import load_orders, resolve_order
from app.calculators import text_slot
from app.config import load_json
from app.llm import validate as v
from app.llm.render import copy_bank
from app.models import (
    Plan,
    Slot,
    decimal_text,
)
from app.planner import match_station, replay_plan


@dataclass(frozen=True, slots=True)
class ExplainInfo:
    """What the model may choose for one plan."""

    available: frozenset[str]
    required: frozenset[str]
    citation_map: Mapping[str, tuple[str, ...]]
    phrase_placeholders: Mapping[str, tuple[str, ...]]
    placeholders: frozenset[str]
    states: Mapping[str, str]


def metric_state(plan: Plan, metric: str) -> str:
    """Abstract state of a receipt: lower, unchanged, higher or unknown."""
    receipt = next((r for r in plan.receipts if r.metric == metric), None)
    if receipt is None or receipt.state in ("unknown", "blocked") or receipt.delta_slot is None:
        return "unknown"
    return {"less": "lower", "more": "higher", "same": "unchanged"}.get(
        receipt.delta_slot.direction, "unknown"
    )


def explain_inputs(plan: Plan) -> ExplainInfo:
    """Derive available/required phrases, citations and placeholders from receipt states."""
    bank = copy_bank()["explain"]
    by_metric = {r.metric: r for r in plan.receipts}
    names = cast(dict[str, str], copy_bank()["placeholders"])
    slot_ids = {s.id for s in plan.slots}
    placeholders = frozenset(n for n, sid in names.items() if sid in slot_ids)
    live = plan.context.mode == "latest"
    available = {"limitation", "free_action"}
    required = {"limitation"}
    if plan.fixed_events:
        available.add("keep_fixed")
    if by_metric["outdoor_contact"].state == "estimated":
        available.add("compare_contact")
    if "errand_direct_pm25" in by_metric and by_metric["errand_direct_pm25"].state == "known_zero":
        available.add("same_walk")
        required.add("same_walk")
    trip = by_metric["trip_direct_pm25"].reason_id
    if trip == "trip_saved":
        available.add("trip_saved")
    elif trip == "trip_ran":
        available.add("trip_ran")
        required.add("trip_ran")
    if by_metric["meal_direct_pm25"].state == "estimated":
        available.add("meal_compare")
    if by_metric["smoke_cadr"].state == "estimated":
        available.add("size_room")
    if any(r.state in ("unknown", "blocked") for r in plan.receipts if r.metric != "free_action"):
        available.add("unknown_value")
        required.add("unknown_value")
    citation_map: dict[str, tuple[str, ...]] = {}
    for phrase in available:
        cites = tuple(bank[phrase]["citations"])
        if live:
            cites = tuple("obs_live" if c == "obs_av" else c for c in cites)
        citation_map[phrase] = cites
    phrase_placeholders = {p: tuple(bank[p]["placeholders"]) for p in available}
    available = {p for p in available if set(phrase_placeholders[p]) <= placeholders}
    states = {
        m: metric_state(plan, m)
        for m in (
            "outdoor_contact",
            "errand_direct_pm25",
            "trip_direct_pm25",
            "meal_direct_pm25",
            "smoke_cadr",
        )
    }
    return ExplainInfo(
        frozenset(available),
        frozenset(required & available),
        citation_map,
        phrase_placeholders,
        placeholders,
        states,
    )


def template_phrases(focus: str, info: ExplainInfo) -> list[str]:
    """Deterministic clause order for the standard template."""
    order = [
        "keep_fixed",
        "compare_contact",
        "same_walk",
        "trip_saved",
        "trip_ran",
        "meal_compare",
        "size_room",
        "free_action",
        "unknown_value",
        "limitation",
    ]
    allowed = v.EXPLAIN_FOCUS[focus]
    return [p for p in order if p in info.available and p in allowed]


def template_clauses(passages: Sequence[Any], question_topics: frozenset[str]) -> list[str]:
    """Deterministic answer: claims of on-topic passages, plus the free source-control option."""
    on_topic = [p for p in passages if p.topic in question_topics] or list(passages[:1])
    clauses = [c for p in on_topic for c in p.approved_claim_ids if c != "source_control"]
    if any(p.id == "activity_p" for p in passages) and "source_control" not in clauses:
        clauses.append("source_control")
    return list(dict.fromkeys(clauses))


@dataclass(frozen=True, slots=True)
class PublicFacts:
    """Approved public facts for a date: aliases, slots and sources. No household data."""

    replay: bool
    available: Mapping[str, str]
    slots: tuple[Slot, ...]
    sources: Mapping[str, tuple[str, ...]]
    bank_ids: Mapping[str, str]
    clause_placeholders: Mapping[str, tuple[str, ...]]
    placeholders: frozenset[str]
    template_clauses: tuple[str, ...]
    template_headline: str
    fingerprint: Mapping[str, Any]


def public_facts(as_of: date, locality: str) -> PublicFacts:
    """Collect replay label, dated order, local PM hour, free action and verification facts."""
    _station, state, jurisdiction = match_station(locality)
    replay = any(h.start.date() == as_of for h in load_archive())
    available: dict[str, str] = {}
    sources: dict[str, tuple[str, ...]] = {}
    bank_ids: dict[str, str] = {}
    slots: list[Slot] = []
    if replay:
        available["replay_label"] = "replay_f"
        sources["replay_label"] = ("obs.av.nov",)
    order = resolve_order(jurisdiction, as_of)
    if order.status in ("stage_active", "stage_revoked"):
        available["order_asof"] = "order_f"
        sources["order_asof"] = order.order_ids[-1:]
        bank_ids["order_asof"] = "order_asof" if order.status == "stage_active" else "order_revoked"
        slots += [s for s in order.slots if s.id == "order.date"]
    if replay and state == "matched":
        plan = (
            replay_plan()
            if as_of.isoformat() == str(load_json("demo.json")["archive_date"])
            else None
        )
        if plan is not None and plan.ranking is not None and plan.ranking.best is not None:
            start = plan.ranking.best.start
            hour = next(h for h in load_archive() if h.start <= start < h.end)
            if hour.value is not None:
                available["local_pm"] = "pm_f"
                sources["local_pm"] = ("obs.av.nov",)
                period = f"{hour.start:%H:%M}–{hour.end:%H:%M}, {hour.start:%d %b %Y}"
                slots.append(
                    text_slot(
                        slot_id="notice.pm",
                        value=decimal_text(hour.value),
                        display=decimal_text(hour.value),
                        unit=hour.unit,
                        fmt="count",
                        source_id="obs.av.nov",
                        evidence_kind="archived observation",
                        period=period,
                    )
                )
                slots.append(
                    text_slot(
                        slot_id="notice.pm_period",
                        value=f"{hour.start.isoformat()}/{hour.end.isoformat()}",
                        display=period,
                        unit="IST",
                        fmt="time",
                        source_id="obs.av.nov",
                        evidence_kind="archived observation",
                    )
                )
    available["free_action"] = "free_f"
    sources["free_action"] = ("health.india",)
    available["verify_notice"] = "check_f"
    sources["verify_notice"] = tuple(sorted({*order.order_ids[-1:], "obs.av.nov"}))
    bank = copy_bank()["notice"]
    names = cast(dict[str, str], copy_bank()["placeholders"])
    slot_ids = {s.id for s in slots}
    placeholders = frozenset(n for n, sid in names.items() if sid in slot_ids)
    clause_placeholders = {c: tuple(bank[bank_ids.get(c, c)]["placeholders"]) for c in available}
    order_clauses = ["replay_label", "order_asof", "local_pm", "free_action", "verify_notice"]
    template = tuple(c for c in order_clauses if c in available)
    signed = sorted(o.signed_url for o in load_orders())
    fingerprint = {
        "as_of": as_of.isoformat(),
        "facts": sorted(available.values()),
        "slots": [s.model_dump(mode="json") for s in slots],
        "signed": signed,
    }
    return PublicFacts(
        replay,
        available,
        tuple(slots),
        sources,
        bank_ids,
        clause_placeholders,
        placeholders,
        template,
        "historical_update" if replay else "neighbourhood_actions",
        fingerprint,
    )
