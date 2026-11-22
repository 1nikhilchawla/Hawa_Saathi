"""Safety gate: route combustion and red-flag symptoms to help before anything else runs.

The decision table, phrase lists and test vectors live in `data/safety.json` and are shared with
the browser mirror in `web/src/safety.ts`; both implement the same algorithm:

1. Normalise text: NFKC, lowercase, drop apostrophes, punctuation to spaces, split on whitespace.
2. Find every phrase of every category as a contiguous token sequence.
3. Classify each hazard mention as negated, past, active or present, using token windows.
4. Combine text findings with structured flags; the most severe state wins. Explicit positive
   flags always escalate; a negated or past mention clears only with `burning_now == "none"`.

The gate never diagnoses and never suggests medicine. Model output can never downgrade it.
"""

from __future__ import annotations

import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache
from typing import Literal, cast

from app.config import load_json, registry
from app.models import SafetyFlags, SafetyResult, SafetyState, Ventilation

Span = tuple[int, int]
Status = Literal["negated", "past", "active", "present"]
SEVERITY: Mapping[SafetyState, int] = {"clear": 0, "clarify": 1, "urgent": 2, "emergency": 3}
KIND_ORDER = ("co", "severe", "child_fast", "urgent_breath")
QUESTION_ORDER = ("q_burning_now", "q_ventilation", "q_heater_vent", "q_symptoms")
HAZARDS = ("charcoal", "biomass", "kerosene", "gas_heater", "heater", "co")


@dataclass(frozen=True, slots=True)
class Rules:
    """Normalised phrase tables loaded from `data/safety.json`."""

    strip_chars: tuple[str, ...]
    space_chars: tuple[str, ...]
    negation_window: int
    active_window: int
    terms: Mapping[str, tuple[tuple[str, ...], ...]]


def _raw_normalise(text: str, strip: Sequence[str], space: Sequence[str]) -> list[str]:
    """Apply NFKC, lowercase, strip and space rules, then split into tokens."""
    out = unicodedata.normalize("NFKC", text).lower()
    for char in strip:
        out = out.replace(char, "")
    for char in space:
        out = out.replace(char, " ")
    return out.split()


@lru_cache(maxsize=1)
def rules() -> Rules:
    """Load and normalise the shared safety tables once."""
    doc = load_json("safety.json")
    strip = tuple(cast(list[str], doc["strip_chars"]))
    space = tuple(cast(list[str], doc["space_chars"]))
    windows = cast(dict[str, int], doc["windows"])
    raw_terms = cast(dict[str, list[str]], doc["terms"])
    terms = {
        name: tuple(tuple(_raw_normalise(p, strip, space)) for p in phrases)
        for name, phrases in raw_terms.items()
    }
    return Rules(strip, space, windows["negation"], windows["active"], terms)


def normalise(text: str) -> list[str]:
    """Return the token list used for matching (identical to the TS mirror)."""
    table = rules()
    return _raw_normalise(text, table.strip_chars, table.space_chars)


def find(tokens: Sequence[str], category: str) -> list[Span]:
    """Return half-open token spans where any phrase of `category` occurs."""
    spans: list[Span] = []
    for phrase in rules().terms[category]:
        width = len(phrase)
        if width == 0:
            continue
        for start in range(len(tokens) - width + 1):
            if tuple(tokens[start : start + width]) == phrase:
                spans.append((start, start + width))
    return spans


def distance(a: Span, b: Span) -> int:
    """Token distance between two spans; 0 when they overlap, 1 when adjacent."""
    if a[1] <= b[0]:
        return b[0] - a[1] + 1
    if b[1] <= a[0]:
        return a[0] - b[1] + 1
    return 0


def _near(span: Span, others: Sequence[Span], window: int) -> bool:
    """True if any span in `others` (not overlapping `span`) lies within `window` tokens."""
    return any(0 < distance(span, other) <= window for other in others)


def classify(tokens: Sequence[str], span: Span) -> Status:
    """Classify one hazard mention as negated, past, active or present."""
    table = rules()
    negations = find(tokens, "negation")
    pasts = find(tokens, "past_future")
    if _near(span, negations, table.negation_window):
        return "negated"
    actives = [a for a in find(tokens, "active") if 0 < distance(span, a) <= table.active_window]
    if _near(span, pasts, table.negation_window) or any(
        _near(a, pasts, table.negation_window) for a in actives
    ):
        return "past"
    return "active" if actives else "present"


@dataclass(slots=True)
class _Findings:
    """Mutable accumulator while evaluating one input."""

    kinds: set[str]
    questions: set[str]
    state: SafetyState = "clear"

    def raise_to(self, state: SafetyState, kind: str | None = None) -> None:
        """Escalate to `state` (never lower) and record the template kind."""
        if SEVERITY[state] > SEVERITY[self.state]:
            self.state = state
        if kind is not None:
            self.kinds.add(kind)

    def ask(self, question: str) -> None:
        """Request one structured clarification."""
        self.raise_to("clarify")
        self.questions.add(question)


def _assess_flags(flags: SafetyFlags, ventilation: Ventilation, out: _Findings) -> None:
    """Apply structured answers. Positive flags always escalate."""
    burning = flags.burning_now
    if flags.suspected_co or burning == "charcoal":
        out.raise_to("emergency", "co")
    elif burning == "biomass":
        if ventilation == "closed":
            out.raise_to("emergency", "co")
        elif ventilation == "unknown":
            out.ask("q_ventilation")
    elif burning in ("gas_heater", "kerosene"):
        if ventilation in ("closed", "unknown"):
            out.raise_to("emergency", "co")
        else:
            out.ask("q_heater_vent")
    elif burning == "unknown":
        out.ask("q_burning_now")
    if (
        flags.blue_lips
        or flags.severe_breathlessness
        or flags.child_distress
        or flags.chest_pain == "new_or_concerning"
    ):
        out.raise_to("emergency", "severe")
    if flags.child_fast_at_rest:
        out.raise_to("urgent", "child_fast")
    if flags.new_breathlessness or flags.chest_pain == "other":
        out.raise_to("urgent", "urgent_breath")


def _hazard_mentions(tokens: Sequence[str]) -> dict[str, list[Status]]:
    """Return the status of every hazard mention, by category."""
    found: dict[str, list[Status]] = {}
    fuel_heater_spans = find(tokens, "kerosene") + find(tokens, "gas_heater")
    for category in HAZARDS:
        for span in find(tokens, category):
            if category == "heater" and any(distance(span, s) <= 2 for s in fuel_heater_spans):
                continue
            found.setdefault(category, []).append(classify(tokens, span))
    return found


def _assess_text(
    tokens: Sequence[str], flags: SafetyFlags, ventilation: Ventilation, out: _Findings
) -> list[str]:
    """Apply text findings and return the matched category names."""
    skip = ("active", "negation", "past_future")
    matched = sorted({c for c in rules().terms if c not in skip and find(tokens, c)})
    mentions = _hazard_mentions(tokens)
    combustion_named = bool(mentions) or bool(find(tokens, "fumes"))
    if combustion_named and find(tokens, "illness"):
        out.raise_to("emergency", "co")
    closed = bool(find(tokens, "closed")) or ventilation == "closed"
    vent: Ventilation = "closed" if closed else ventilation
    confirmed_none = flags.burning_now == "none"
    for category, statuses in mentions.items():
        for status in statuses:
            _apply_mention(category, status, vent, confirmed_none, out)
    _assess_symptoms(tokens, out)
    return matched


def _apply_mention(
    category: str, status: Status, vent: Ventilation, confirmed_none: bool, out: _Findings
) -> None:
    """Apply the decision table to one classified hazard mention."""
    if status in ("negated", "past"):
        if not confirmed_none:
            out.ask("q_burning_now")
        return
    if status == "present" and confirmed_none and vent != "closed" and category != "co":
        return
    if category == "co":
        out.raise_to("emergency", "co")
    elif category == "charcoal":
        if status == "active" or vent == "closed":
            out.raise_to("emergency", "co")
        else:
            out.ask("q_burning_now")
    elif category == "biomass":
        if vent == "closed":
            out.raise_to("emergency", "co")
        elif status == "active" and vent == "unknown":
            out.ask("q_ventilation")
        elif status == "present":
            out.ask("q_burning_now")
    elif category in ("kerosene", "gas_heater"):
        if vent == "closed" or (status == "active" and vent == "unknown"):
            out.raise_to("emergency", "co")
        elif status == "active":
            out.ask("q_heater_vent")
        else:
            out.ask("q_burning_now")
    else:
        out.ask("q_burning_now")


def _assess_symptoms(tokens: Sequence[str], out: _Findings) -> None:
    """Route red-flag and urgent symptoms named in text."""
    window = rules().negation_window
    negations = find(tokens, "negation")

    def present(category: str) -> bool:
        return any(not _near(s, negations, window) for s in find(tokens, category))

    if any(present(c) for c in ("blue_lips", "cant_speak", "severe_breathing", "chest_pain")):
        out.raise_to("emergency", "severe")
    if present("fast_breathing"):
        out.raise_to("urgent", "child_fast" if find(tokens, "child") else "urgent_breath")
    if present("breathless"):
        out.raise_to("urgent", "urgent_breath")


def assess_safety(flags: SafetyFlags, text: str, ventilation: Ventilation) -> SafetyResult:
    """Return the safety routing for structured flags plus free text.

    Args:
        flags: structured answers from the safety questions.
        text: free text (may be empty); never stored or sent anywhere by this function.
        ventilation: structured ventilation answer.

    Returns:
        A SafetyResult whose state is clear, clarify, urgent or emergency. Emergency and urgent
        results carry template IDs; clarify carries exactly one question ID.
    """
    out = _Findings(kinds=set(), questions=set())
    _assess_flags(flags, ventilation, out)
    tokens = normalise(text)
    matched = _assess_text(tokens, flags, ventilation, out)
    medicine = bool(find(tokens, "medicine"))
    level = SEVERITY[out.state]
    kinds = tuple(k for k in KIND_ORDER if k in out.kinds and _kind_level(k) == level)
    question = None
    if out.state == "clarify":
        question = next(q for q in QUESTION_ORDER if q in out.questions)
    return SafetyResult(
        state=out.state,
        kinds=kinds,
        template_ids=kinds,
        question_id=question,
        medicine=medicine,
        matched=tuple(matched),
    )


def _kind_level(kind: str) -> int:
    """Severity level of a template kind."""
    return SEVERITY["emergency"] if kind in ("co", "severe") else SEVERITY["urgent"]


@dataclass(frozen=True, slots=True)
class HelpLine:
    """One emergency or urgent instruction in English and Hindi, with its sources."""

    template_id: str
    severity: str
    en: str
    hi: str
    source_ids: tuple[str, ...]
    review_status: str


def help_lines(template_ids: Sequence[str]) -> tuple[HelpLine, ...]:
    """Render help templates with the emergency number taken from the `india_help` slot."""
    doc = load_json("safety.json")
    templates = cast(dict[str, dict[str, object]], doc["templates"])
    review = cast(dict[str, str], doc["template_review"])
    number = format(registry().dec("india_help"), "f")
    lines = []
    for template_id in template_ids:
        tpl = templates[template_id]
        lines.append(
            HelpLine(
                template_id=template_id,
                severity=str(tpl["severity"]),
                en=str(tpl["en"]).replace("{india_help}", number),
                hi=str(tpl["hi"]).replace("{india_help}", number),
                source_ids=tuple(cast(list[str], tpl["source_ids"])),
                review_status=review[template_id],
            )
        )
    return tuple(lines)


def blocks_planning(result: SafetyResult) -> bool:
    """True when routine planning, ranking, caches and AI must not run."""
    return result.state != "clear"
