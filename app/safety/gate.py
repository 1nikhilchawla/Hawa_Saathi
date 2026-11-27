"""Safety gate: route combustion and red-flag symptoms to help before anything else runs.

The concepts, rules, questions, help copy and test vectors live in `data/safety.json`, shared with
the browser mirror in `web/src/safety.ts`; both implement the same algorithm:

1. Normalise text: NFKC, lowercase, fold nukta and chandrabindu, drop apostrophes, punctuation to
   spaces, split on whitespace, then collapse repeated Latin letters (aaag -> ag, tezz -> tez).
2. Find every mention of every concept. A variant is a contiguous token sequence after the same
   normalisation; a trailing `*` matches any token starting with the stem (wheez* -> wheezing).
3. Classify each mention: negated (the concept nearest a negation word; a "nahi" inside a concept
   such as "saans nahi aa rahi" is not a negation), past (a past or resolved marker beside it),
   active (an "is burning / on" word beside it) or present.
4. A rule fires when its concepts fall within a token window of each other, in either order.
   Current mentions raise the rule's state; past-only mentions ask one question; negated mentions
   and exclusions in the same window (a fire drill, gas in the stomach) do not count.
5. Structured flags and the combustion table add their own findings; the most severe state wins.

The gate never diagnoses and never suggests medicine. Model output can never downgrade it.
"""

from __future__ import annotations

import re
import unicodedata
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from functools import lru_cache, partial
from typing import Literal, cast

from app.config import load_json, registry
from app.models import SafetyFlags, SafetyResult, SafetyState, Ventilation

Span = tuple[int, int]
Status = Literal["negated", "past", "active", "present"]
SEVERITY: Mapping[SafetyState, int] = {"clear": 0, "clarify": 1, "urgent": 2, "emergency": 3}
KIND_ORDER = ("fire", "gas_leak", "co", "unconscious", "severe", "child_fast", "urgent_breath")
QUESTION_ORDER = (
    "q_co_symptom",
    "q_burning_now",
    "q_ventilation",
    "q_heater_vent",
    "q_symptoms",
)
# Context concepts: they qualify other mentions and are never negated themselves.
CONTEXT = ("NEGATION", "PAST", "ACTIVE")
# Sub-concepts of the combustion decision table, and the heater phrases a bare "heater" sits in.
HAZARDS = ("CHARCOAL", "BIOMASS", "KEROSENE", "GAS_HEATER", "HEATER")
FUEL_HEATERS = ("KEROSENE", "GAS_HEATER")
COLLAPSE = re.compile(r"([a-z])\1+")
WILDCARD = "*"


@dataclass(frozen=True, slots=True)
class Variant:
    """One normalised spelling of a concept; `prefix` lets the last token match by stem."""

    tokens: tuple[str, ...]
    prefix: bool


@dataclass(frozen=True, slots=True)
class Rule:
    """A decision rule over concepts (see `rules` in `data/safety.json`)."""

    rule_id: str
    match: tuple[tuple[str, ...], ...]
    state: SafetyState
    kinds: tuple[str, ...]
    question: str | None
    past_question: str | None
    unless: tuple[str, ...]
    overlap_unless: tuple[str, ...]
    past_ok: tuple[str, ...]
    window: int


@dataclass(frozen=True, slots=True)
class Rules:
    """Normalised concept tables loaded from `data/safety.json`."""

    strip_chars: tuple[str, ...]
    space_chars: tuple[str, ...]
    fold: Mapping[str, str]
    negation_window: int
    past_window: int
    active_window: int
    concepts: Mapping[str, tuple[Variant, ...]]
    groups: Mapping[str, tuple[str, ...]]
    rules: tuple[Rule, ...]


@dataclass(frozen=True, slots=True)
class Mention:
    """A classified mention of a concept (or group) in the text."""

    span: Span
    status: Status


def _raw_normalise(
    text: str, strip: Sequence[str], space: Sequence[str], fold: Mapping[str, str]
) -> list[str]:
    """NFKC, lowercase, fold, strip and space rules, split, then collapse repeated letters."""
    out = unicodedata.normalize("NFKC", text).lower()
    for source, target in fold.items():
        out = out.replace(source, target)
    for char in strip:
        out = out.replace(char, "")
    for char in space:
        out = out.replace(char, " ")
    return [COLLAPSE.sub(r"\1", token) for token in out.split()]


def _variant(
    raw: str, strip: Sequence[str], space: Sequence[str], fold: Mapping[str, str]
) -> Variant:
    """Normalise one concept spelling; a trailing `*` makes its last token a stem."""
    prefix = raw.endswith(WILDCARD)
    tokens = _raw_normalise(raw.rstrip(WILDCARD), strip, space, fold)
    return Variant(tuple(tokens), prefix)


@lru_cache(maxsize=1)
def rules() -> Rules:
    """Load and normalise the shared safety tables once."""
    doc = load_json("safety.json")
    strip = tuple(cast(list[str], doc["strip_chars"]))
    space = tuple(cast(list[str], doc["space_chars"]))
    fold = cast(dict[str, str], doc["fold"])
    windows = cast(dict[str, int], doc["windows"])
    raw_concepts = cast(dict[str, list[str]], doc["concepts"])
    concepts = {
        name: tuple(_variant(v, strip, space, fold) for v in variants)
        for name, variants in raw_concepts.items()
    }
    groups = {k: tuple(v) for k, v in cast(dict[str, list[str]], doc["groups"]).items()}
    table = tuple(_rule(r, windows["rule"]) for r in cast(list[dict[str, object]], doc["rules"]))
    return Rules(
        strip,
        space,
        fold,
        windows["negation"],
        windows["past"],
        windows["active"],
        concepts,
        groups,
        table,
    )


def _rule(raw: Mapping[str, object], default_window: int) -> Rule:
    """Build one rule from its JSON form."""

    def names(key: str) -> tuple[str, ...]:
        """A list field of the rule as a tuple (empty when absent)."""
        return tuple(cast(list[str], raw.get(key, [])))

    return Rule(
        rule_id=str(raw["id"]),
        match=tuple(tuple(alt) for alt in cast(list[list[str]], raw["match"])),
        state=cast(SafetyState, raw["state"]),
        kinds=names("kinds"),
        question=cast(str | None, raw.get("question")),
        past_question=cast(str | None, raw.get("past_question")),
        unless=names("unless"),
        overlap_unless=names("overlap_unless"),
        past_ok=names("past_ok"),
        window=int(cast(int, raw.get("window", default_window))),
    )


def normalise(text: str) -> list[str]:
    """Return the token list used for matching (identical to the TS mirror)."""
    table = rules()
    return _raw_normalise(text, table.strip_chars, table.space_chars, table.fold)


def _variant_spans(tokens: Sequence[str], variant: Variant) -> list[Span]:
    """Spans where a variant occurs as a contiguous token sequence."""
    width = len(variant.tokens)
    spans: list[Span] = []
    for start in range(len(tokens) - width + 1):
        window = tokens[start : start + width]
        head_ok = tuple(window[:-1]) == variant.tokens[:-1]
        last, want = window[-1], variant.tokens[-1]
        last_ok = last.startswith(want) if variant.prefix else last == want
        if head_ok and last_ok:
            spans.append((start, start + width))
    return spans


def concept_spans(tokens: Sequence[str]) -> dict[str, list[Span]]:
    """Every concept's spans in the text (sorted, without duplicates)."""
    return {
        name: sorted({s for v in variants for s in _variant_spans(tokens, v)})
        for name, variants in rules().concepts.items()
    }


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


def _negated(spans: Mapping[str, list[Span]]) -> set[Span]:
    """Spans negated by the nearest negation word (ties go to the concept before it)."""
    window = rules().negation_window
    candidates = sorted({s for name, found in spans.items() if name not in CONTEXT for s in found})
    negated: set[Span] = set()
    for neg in spans["NEGATION"]:
        if any(c[0] <= neg[0] and neg[1] <= c[1] for c in candidates):
            continue  # "nahi" inside "saans nahi aa rahi" or "bol nahi pa" belongs to that concept
        near = [
            (distance(neg, c), 0 if c[1] <= neg[0] else 1, c)
            for c in candidates
            if 0 < distance(neg, c) <= window
        ]
        if near:
            negated.add(min(near)[2])
    return negated


def _status(span: Span, spans: Mapping[str, list[Span]], negated: set[Span]) -> Status:
    """Classify one mention as negated, past, active or present."""
    table = rules()
    if span in negated:
        return "negated"
    pasts = spans["PAST"]
    actives = [a for a in spans["ACTIVE"] if 0 < distance(span, a) <= table.active_window]
    if _near(span, pasts, table.past_window) or any(
        _near(a, pasts, table.past_window) for a in actives
    ):
        return "past"
    return "active" if actives else "present"


def mentions(tokens: Sequence[str]) -> dict[str, list[Mention]]:
    """Classified mentions of every concept and group in the text."""
    spans = concept_spans(tokens)
    negated = _negated(spans)
    out = {
        name: [Mention(s, _status(s, spans, negated)) for s in found]
        for name, found in spans.items()
    }
    for group, members in rules().groups.items():
        found = sorted({s for m in members for s in spans[m]})
        out[group] = [Mention(s, _status(s, spans, negated)) for s in found]
    return out


def _gap(mention: Mention, chosen: Sequence[Mention]) -> int:
    """Smallest token distance from a mention to any already chosen mention."""
    return min(distance(mention.span, c.span) for c in chosen)


def _rank(mention: Mention, chosen: Sequence[Mention]) -> tuple[bool, int, Span]:
    """Preference among candidate mentions: current before past, then nearest, then earliest."""
    return (mention.status == "past", _gap(mention, chosen), mention.span)


def _excluded(rule: Rule, chosen: Sequence[Mention], found: Mapping[str, list[Mention]]) -> bool:
    """True when an exclusion is in the rule window, or an overlap exclusion covers a mention."""
    for name in rule.unless:
        if any(m.status != "negated" and _gap(m, chosen) <= rule.window for m in found[name]):
            return True
    return any(_gap(m, chosen) == 0 for name in rule.overlap_unless for m in found[name])


def _match_alternative(
    rule: Rule, alternative: Sequence[str], found: Mapping[str, list[Mention]]
) -> Status | None:
    """Best status of one concept combination: "present" (current), "past" or None."""
    first, *rest = alternative
    seen_past = False
    for anchor in found[first]:
        if anchor.status == "negated":
            continue
        chosen = [anchor]
        for name in rest:
            options = [
                m for m in found[name] if m.status != "negated" and _gap(m, chosen) <= rule.window
            ]
            if not options:
                break
            chosen.append(min(options, key=partial(_rank, chosen=tuple(chosen))))
        else:
            if _excluded(rule, chosen, found):
                continue
            relevant = [
                m for m, n in zip(chosen, alternative, strict=True) if n not in rule.past_ok
            ]
            if relevant and all(m.status == "past" for m in relevant):
                seen_past = True
            else:
                return "present"
    return "past" if seen_past else None


def _match_rule(rule: Rule, found: Mapping[str, list[Mention]]) -> Status | None:
    """The rule's outcome over all its alternatives: current wins over past."""
    outcome: Status | None = None
    for alternative in rule.match:
        result = _match_alternative(rule, alternative, found)
        if result == "present":
            return "present"
        if result == "past":
            outcome = "past"
    return outcome


@dataclass(slots=True)
class _Findings:
    """Mutable accumulator while evaluating one input."""

    kinds: dict[str, SafetyState]
    questions: set[str]
    state: SafetyState = "clear"

    def raise_to(self, state: SafetyState, kind: str | None = None) -> None:
        """Escalate to `state` (never lower) and record the template kind at that state."""
        if SEVERITY[state] > SEVERITY[self.state]:
            self.state = state
        if kind is not None and SEVERITY[state] > SEVERITY[self.kinds.get(kind, "clear")]:
            self.kinds[kind] = state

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


def _assess_rules(found: Mapping[str, list[Mention]], out: _Findings) -> None:
    """Apply every concept rule: current mentions raise its state, past ones ask a question."""
    for rule in rules().rules:
        outcome = _match_rule(rule, found)
        if outcome == "present":
            if rule.state == "clarify" and rule.question is not None:
                out.ask(rule.question)
            for kind in rule.kinds:
                out.raise_to(rule.state, kind)
        elif outcome == "past" and rule.past_question is not None:
            # A past or resolved mention always gets one question (ALIGN-03), never silence.
            out.ask(rule.past_question)


def _assess_combustion(
    found: Mapping[str, list[Mention]],
    ventilation: Ventilation,
    confirmed_none: bool,
    out: _Findings,
) -> None:
    """The combustion decision table for bare mentions of a fuel or heater."""
    closed = any(m.status != "negated" for m in found["CLOSED"]) or ventilation == "closed"
    vent: Ventilation = "closed" if closed else ventilation
    fuel_heaters = [m.span for name in FUEL_HEATERS for m in found[name]]
    for category in HAZARDS:
        for mention in found[category]:
            if category == "HEATER" and any(distance(mention.span, s) <= 2 for s in fuel_heaters):
                continue
            _apply_mention(category, mention.status, vent, confirmed_none, out)


def _apply_mention(
    category: str, status: Status, vent: Ventilation, confirmed_none: bool, out: _Findings
) -> None:
    """Apply the decision table to one classified combustion mention."""
    if status == "past" or (status == "negated" and not confirmed_none):
        out.ask("q_burning_now")
        return
    if status == "negated":
        return
    if status == "present" and confirmed_none and vent != "closed":
        return
    if category == "CHARCOAL":
        if status == "active" or vent == "closed":
            out.raise_to("emergency", "co")
        else:
            out.ask("q_burning_now")
    elif category == "BIOMASS":
        if vent == "closed":
            out.raise_to("emergency", "co")
        elif status == "active" and vent == "unknown":
            out.ask("q_ventilation")
        elif status == "present":
            out.ask("q_burning_now")
    elif category in FUEL_HEATERS:
        if vent == "closed" or (status == "active" and vent == "unknown"):
            out.raise_to("emergency", "co")
        elif status == "active":
            out.ask("q_heater_vent")
        else:
            out.ask("q_burning_now")
    else:
        out.ask("q_burning_now")


def assess_safety(flags: SafetyFlags | None, text: str, ventilation: Ventilation) -> SafetyResult:
    """Return the safety routing for structured flags plus free text.

    Args:
        flags: structured answers from the safety questions, or None when the household has not
            answered them yet (text-only screening: nothing counts as confirmed "none").
        text: free text (may be empty); never stored or sent anywhere by this function.
        ventilation: structured ventilation answer.

    Returns:
        A SafetyResult whose state is clear, clarify, urgent or emergency. Emergency and urgent
        results carry template IDs; clarify carries exactly one question ID.
    """
    out = _Findings(kinds={}, questions=set())
    if flags is not None:
        _assess_flags(flags, ventilation, out)
    found = mentions(normalise(text))
    confirmed_none = flags is not None and flags.burning_now == "none"
    _assess_rules(found, out)
    _assess_combustion(found, ventilation, confirmed_none, out)
    kinds = tuple(k for k in KIND_ORDER if out.kinds.get(k) == out.state)
    question = None
    if out.state == "clarify":
        question = next(q for q in QUESTION_ORDER if q in out.questions)
    matched = sorted(n for n, hits in found.items() if hits and n not in CONTEXT)
    return SafetyResult(
        state=out.state,
        kinds=kinds,
        template_ids=kinds,
        question_id=question,
        medicine=bool(found["MEDICINE"]),
        matched=tuple(matched),
    )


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
    lpg = format(registry().dec("lpg_help"), "f")
    lines = []
    for template_id in template_ids:
        tpl = templates[template_id]
        lines.append(
            HelpLine(
                template_id=template_id,
                severity=str(tpl["severity"]),
                en=str(tpl["en"]).replace("{india_help}", number).replace("{lpg_help}", lpg),
                hi=str(tpl["hi"]).replace("{india_help}", number).replace("{lpg_help}", lpg),
                source_ids=tuple(cast(list[str], tpl["source_ids"])),
                review_status=review[template_id],
            )
        )
    return tuple(lines)


def blocks_planning(result: SafetyResult) -> bool:
    """True when routine planning, ranking, caches and AI must not run."""
    return result.state != "clear"
