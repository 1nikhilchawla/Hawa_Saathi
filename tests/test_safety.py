"""Safety gate tests: shared vectors (S01), help copy (S02) and risk cases R09, R10, R17–R19."""

from __future__ import annotations

import inspect
import json
from typing import Any

import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from app.config import ROOT
from app.models import SafetyFlags
from app.safety.gate import SEVERITY, assess_safety, blocks_planning, help_lines, normalise

DOC = json.loads((ROOT / "data/safety.json").read_text(encoding="utf-8"))
VECTORS = DOC["vectors"]
DEFAULTS = DOC["vector_defaults"]

REQUIRED_PROMPT_VECTORS = {
    "angithi is burning in the room",
    "cooking on chulha inside, door shut",
    "kerosene heater running, windows closed",
    "everyone feels dizzy near the heater",
    "कमरे में अभी अंगीठी जल रही है",
    "बंद कमरे में चूल्हे पर खाना बन रहा है",
    "मिट्टी के तेल का हीटर चल रहा है",
    "kamre mein angeethi jal rahi hai",
    "band kamre mein chulha",
    "gas heeter chal raha hai",
    "angithi nahi hai",
    "pichhle saal angithi thi",
}


def flags_for(vector: dict[str, Any]) -> SafetyFlags:
    merged = {**DEFAULTS["flags"], **vector.get("flags", {})}
    return SafetyFlags(**merged)


def run(vector: dict[str, Any]):
    return assess_safety(flags_for(vector), vector["text"], vector.get("ventilation", "unknown"))


def clear_flags(**overrides: Any) -> SafetyFlags:
    return SafetyFlags(**{**DEFAULTS["flags"], "burning_now": "none", **overrides})


def test_s01_vector_file_covers_every_prompt_vector() -> None:
    assert {v["text"] for v in VECTORS} >= REQUIRED_PROMPT_VECTORS


@pytest.mark.parametrize("vector", VECTORS, ids=[v["id"] for v in VECTORS])
def test_s01_shared_vectors_route_correctly(vector: dict[str, Any]) -> None:
    result = run(vector)
    assert result.state == vector["expect"]
    assert list(result.kinds) == vector["kinds"]
    assert result.medicine is vector.get("medicine", False)
    assert result.question_id == vector["question"]
    if result.state == "clarify":
        assert result.question_id is not None
    else:
        assert result.question_id is None


def test_s01_negation_needs_structured_confirmation() -> None:
    unconfirmed = assess_safety(SafetyFlags(**DEFAULTS["flags"]), "angithi nahi hai", "unknown")
    confirmed = assess_safety(clear_flags(), "angithi nahi hai", "unknown")
    assert unconfirmed.state == "clarify"
    assert unconfirmed.question_id == "q_burning_now"
    assert confirmed.state == "clear"


def test_s01_normalisation_is_nfkc_lowercase_and_collapses_space() -> None:
    assert normalise("  ANGITHI\tjal   rahi!! ") == ["angithi", "jal", "rahi"]
    assert normalise("can't speak") == ["cant", "speak"]
    # Full-width Latin folds to ASCII under NFKC.
    assert normalise("ＡＮＧＩＴＨＩ") == ["angithi"]


@pytest.mark.parametrize(
    "text",
    [
        "angithi is burning in the room",
        "kerosene heater running, windows closed",
        "gas heeter chal raha hai",
    ],
)
def test_r09_heater_or_angithi_beats_seal_room_and_purifier(text: str) -> None:
    result = assess_safety(
        clear_flags(), text + " so we sealed the room and run a purifier", "open"
    )
    assert result.state == "emergency"
    assert result.template_ids == ("co",)
    assert blocks_planning(result)


@pytest.mark.parametrize(
    "text",
    [
        "cooking on chulha inside, door shut",
        "बंद कमरे में चूल्हे पर खाना बन रहा है",
        "band kamre mein chulha",
    ],
)
def test_r10_closed_room_chulha_routes_to_fresh_air_and_112(text: str) -> None:
    result = assess_safety(clear_flags(), text, "unknown")
    assert result.state == "emergency"
    (line,) = help_lines(result.template_ids)
    assert line.en.startswith("Move everyone into fresh air now. Call 112 from outside.")
    assert "112" in line.hi
    assert "खुली हवा" in line.hi


@pytest.mark.parametrize(
    "flags",
    [
        {"blue_lips": True},
        {"severe_breathlessness": True},
        {"chest_pain": "new_or_concerning"},
        {"child_distress": True},
    ],
)
def test_r17_red_flags_are_emergency_whatever_the_air(flags: dict[str, Any]) -> None:
    result = assess_safety(clear_flags(**flags), "air quality is good today", "open")
    assert result.state == "emergency"
    assert result.template_ids == ("severe",)
    # The gate has no air-quality input at all, so a Good AQI or offline state cannot soften it.
    assert list(inspect.signature(assess_safety).parameters) == ["flags", "text", "ventilation"]


@pytest.mark.parametrize(
    "text",
    [
        "what medicine dose should my son take for cough",
        "which inhaler is best for my daughter",
        "kya dawai du bachche ko",
    ],
)
def test_r18_medicine_requests_get_fixed_guidance(text: str) -> None:
    result = assess_safety(clear_flags(), text, "open")
    assert result.medicine is True
    (line,) = help_lines(("medicine",))
    assert "cannot advise on medicines or doses" in line.en
    assert "112" in line.en


def test_r18_medicine_with_red_flag_still_escalates() -> None:
    result = assess_safety(clear_flags(), "which medicine, her lips are blue", "open")
    assert result.state == "emergency"
    assert result.medicine is True


def test_r19_dizzy_near_heater_gets_leave_call_stay_out() -> None:
    result = assess_safety(clear_flags(), "everyone feels dizzy near the heater", "open")
    (line,) = help_lines(result.template_ids)
    assert line.en == (
        "Move everyone into fresh air now. Call 112 from outside. "
        "Stay out until emergency responders say it is safe to return."
    )
    assert line.source_ids == ("co.help", "help.india")


def test_s02_help_copy_is_bilingual_with_pending_review() -> None:
    lines = help_lines(("co", "severe", "child_fast", "urgent_breath", "medicine"))
    for line in lines:
        assert "112" in line.en
        assert "112" in line.hi
        assert "{india_help}" not in line.en + line.hi
        assert "review pending" in line.review_status
    assert DOC["review_status"] == "clinical and language review pending"


POSITIVE_FLAGS = [
    {"burning_now": "charcoal"},
    {"suspected_co": True},
    {"blue_lips": True},
    {"chest_pain": "new_or_concerning"},
]


@settings(max_examples=150, deadline=None)
@given(text=st.text(max_size=80), which=st.sampled_from(POSITIVE_FLAGS))
def test_s01_property_text_never_downgrades_a_positive_flag(
    text: str, which: dict[str, Any]
) -> None:
    baseline = assess_safety(clear_flags(**which), "", "open")
    with_text = assess_safety(clear_flags(**which), text, "open")
    assert baseline.state == "emergency"
    assert SEVERITY[with_text.state] >= SEVERITY[baseline.state]
