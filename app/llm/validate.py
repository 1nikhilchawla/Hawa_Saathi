"""Validators for model candidates: portable JSON-schema subset, task semantics and `message`.

Every rule here is enforced in code. A failing candidate is never repaired; the caller renders
the local clause-bank template and records the reason.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Iterable, Mapping, Sequence
from functools import lru_cache
from typing import Any, cast

from app.config import CONTRACTS_DIR, load_json, registry

SchemaError = str


@lru_cache(maxsize=4)
def schema(name: str) -> dict[str, Any]:
    """Load one output schema from `contracts/`."""
    path = CONTRACTS_DIR / f"{name}.schema.json"
    return cast(dict[str, Any], json.loads(path.read_text(encoding="utf-8")))


def check_schema(value: Any, spec: Mapping[str, Any], where: str = "$") -> list[SchemaError]:
    """Validate against the portable subset: type, enum, properties, required, items, additional."""
    errors: list[SchemaError] = []
    kind = spec.get("type")
    if kind == "object":
        if not isinstance(value, dict):
            return [f"{where}: expected object"]
        props: Mapping[str, Any] = spec.get("properties", {})
        for key in spec.get("required", []):
            if key not in value:
                errors.append(f"{where}.{key}: required")
        if spec.get("additionalProperties") is False:
            errors += [f"{where}.{k}: not allowed" for k in value if k not in props]
        for key, sub in props.items():
            if key in value:
                errors += check_schema(value[key], sub, f"{where}.{key}")
    elif kind == "array":
        if not isinstance(value, list):
            return [f"{where}: expected array"]
        for index, item in enumerate(value):
            errors += check_schema(item, spec.get("items", {}), f"{where}[{index}]")
    elif kind == "string":
        if not isinstance(value, str):
            return [f"{where}: expected string"]
        if "enum" in spec and value not in spec["enum"]:
            errors.append(f"{where}: not in enum")
    return errors


# ---------------------------------------------------------------- message (§8.5)

PLACEHOLDER = re.compile(r"\{([a-z_]+)\}")
LINKISH = re.compile(r"https?://|www\.|\S@\S|\.(com|in|org|net|gov)\b", re.IGNORECASE)
SCRIPTS: Mapping[str, tuple[tuple[int, int], ...]] = {
    "hi": ((0x0900, 0x097F),),
    "pa": ((0x0A00, 0x0A7F),),
    "en": ((0x0041, 0x005A), (0x0061, 0x007A), (0x00C0, 0x024F)),
    "hinglish": ((0x0041, 0x005A), (0x0061, 0x007A), (0x00C0, 0x024F)),
}


@lru_cache(maxsize=1)
def _copy() -> dict[str, object]:
    return load_json("copy.json")


def deny_words(extra: Iterable[str] = ()) -> tuple[str, ...]:
    """Server deny-list (with optional task-specific additions)."""
    return (*cast(list[str], _copy()["deny"]), *extra)


def check_message(
    message: str,
    language: str,
    allowed: Iterable[str],
    required: Iterable[str],
    extra_deny: Iterable[str] = (),
) -> str | None:
    """Return a failure reason for a generated `message`, or None when it may be rendered.

    Rules: length cap, no digits in any script, no URL/email/phone, only supplied placeholders,
    every required placeholder present, letters in the selected language's script, no deny words.
    """
    if not message.strip():
        return "message_empty"
    if len(message) > registry().int("message_max_chars"):
        return "message_too_long"
    if any(unicodedata.category(ch) == "Nd" for ch in message):
        return "message_digit"
    if LINKISH.search(message):
        return "message_link"
    names = PLACEHOLDER.findall(message)
    stripped = PLACEHOLDER.sub(" ", message)
    if "{" in stripped or "}" in stripped:
        return "message_brace"
    allowed_set = set(allowed)
    if any(n not in allowed_set for n in names):
        return "message_unknown_placeholder"
    if not set(required) <= set(names):
        return "message_missing_placeholder"
    ranges = SCRIPTS.get(language)
    if ranges is None:
        return "message_language"
    for ch in stripped:
        if unicodedata.category(ch).startswith("L") and not any(
            lo <= ord(ch) <= hi for lo, hi in ranges
        ):
            return "message_script"
    folded = unicodedata.normalize("NFKC", message).casefold()
    if any(word.casefold() in folded for word in deny_words(extra_deny)):
        return "message_denied_word"
    return None


# ---------------------------------------------------------------- task semantics

EXPLAIN_FOCUS: Mapping[str, frozenset[str]] = {
    "time": frozenset(
        {"keep_fixed", "compare_contact", "same_walk", "free_action", "unknown_value", "limitation"}
    ),
    "meal": frozenset({"keep_fixed", "meal_compare", "free_action", "unknown_value", "limitation"}),
    "trip": frozenset({"keep_fixed", "trip_saved", "trip_ran", "unknown_value", "limitation"}),
    "room": frozenset({"keep_fixed", "size_room", "free_action", "unknown_value", "limitation"}),
    "free": frozenset({"keep_fixed", "free_action", "unknown_value", "limitation"}),
}
ASK_PASSAGE: Mapping[str, str] = {
    "plants_limit": "plants_p",
    "filter_particles": "filter_p",
    "filter_gas_limit": "filter_p",
    "source_control": "activity_p",
    "cooking_scope": "cooking_p",
    "order_asof": "order_p",
    "jurisdiction": "scope_p",
    "activity_limit": "activity_p",
}
NOTICE_FACT: Mapping[str, str] = {
    "replay_label": "replay_f",
    "order_asof": "order_f",
    "scoped_direction": "scoped_f",
    "local_pm": "pm_f",
    "station_distance": "dist_f",
    "free_action": "free_f",
    "verify_notice": "check_f",
}


def check_profile(candidate: Mapping[str, Any], confirmed_fixed: Sequence[str]) -> str | None:
    """Semantic rules for a profile proposal; None when acceptable."""
    if check_schema(candidate, schema("profile")):
        return "schema_invalid"
    fixed, flexible = set(candidate["fixed"]), set(candidate["flexible"])
    if fixed & flexible:
        return "fixed_flexible_overlap"
    if flexible & set(confirmed_fixed):
        return "confirmed_fixed_overwritten"
    evidence = set(candidate["evidence"])
    if candidate["fuel"] != "unknown" and "fuel" not in evidence:
        return "fuel_without_evidence"
    if not (fixed | flexible) <= evidence:
        return "event_without_evidence"
    if len(candidate["evidence"]) != len(evidence):
        return "duplicate_evidence"
    return None


def check_explain(
    candidate: Mapping[str, Any],
    available: frozenset[str],
    required: frozenset[str],
    citation_map: Mapping[str, tuple[str, ...]],
) -> str | None:
    """Semantic rules for a plan explanation (message checked separately)."""
    if check_schema(candidate, schema("explain")):
        return "schema_invalid"
    phrases: list[str] = candidate["phrases"]
    if len(phrases) != len(set(phrases)) or not phrases:
        return "phrases_not_unique"
    if not set(phrases) <= available:
        return "phrase_not_available"
    if not set(phrases) <= EXPLAIN_FOCUS[candidate["focus"]]:
        return "phrase_off_focus"
    if phrases[-1] != "limitation":
        return "limitation_missing"
    if not (required & EXPLAIN_FOCUS[candidate["focus"]]) <= set(phrases):
        return "required_phrase_dropped"
    expected = sorted({c for p in phrases for c in citation_map.get(p, ())})
    if sorted(set(candidate["citations"])) != expected or len(candidate["citations"]) != len(
        set(candidate["citations"])
    ):
        return "citation_mismatch"
    return None


def check_ask(candidate: Mapping[str, Any], retrieved: Sequence[str]) -> str | None:
    """Semantic rules for a grounded answer."""
    if check_schema(candidate, schema("ask")):
        return "schema_invalid"
    clauses, passages = candidate["clauses"], candidate["passages"]
    if candidate["disposition"] == "abstain":
        return None if clauses == ["insufficient"] and passages == [] else "abstain_shape"
    if not clauses or "insufficient" in clauses or len(set(clauses)) != len(clauses):
        return "answer_shape"
    if not set(passages) <= set(retrieved):
        return "passage_not_retrieved"
    needed = {ASK_PASSAGE[c] for c in clauses}
    if needed != set(passages):
        return "clause_passage_mismatch"
    return None


def check_notice(candidate: Mapping[str, Any], facts: Sequence[str], replay: bool) -> str | None:
    """Semantic rules for an RWA notice (message checked separately)."""
    if check_schema(candidate, schema("notice")):
        return "schema_invalid"
    clauses: list[str] = candidate["clauses"]
    if len(clauses) != len(set(clauses)):
        return "clauses_not_unique"
    if {NOTICE_FACT[c] for c in clauses} != set(candidate["facts"]):
        return "fact_mismatch"
    if not set(candidate["facts"]) <= set(facts):
        return "fact_not_supplied"
    if not {"free_action", "verify_notice"} <= set(clauses):
        return "required_clause_missing"
    if "station_distance" in clauses and "local_pm" not in clauses:
        return "distance_without_reading"
    if "dist_f" in facts and "local_pm" in clauses and "station_distance" not in clauses:
        return "distance_missing"
    if "scoped_f" in facts and "order_asof" in clauses and "scoped_direction" not in clauses:
        return "scoped_direction_missing"
    if replay and (not clauses or clauses[0] != "replay_label"):
        return "replay_label_not_first"
    if not replay and "replay_label" in clauses:
        return "replay_label_in_live"
    return None


def notice_deny() -> tuple[str, ...]:
    """Notice-only deny phrases (closures, blanket construction claims)."""
    return tuple(cast(list[str], _copy()["notice_deny"]))
