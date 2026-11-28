"""Render clause IDs and placeholder messages into server-filled text, and build AI results."""

from __future__ import annotations

import re
import uuid
from collections.abc import Mapping, Sequence
from functools import lru_cache
from typing import Any, Literal, cast

from app.calculators import help_number_slot
from app.config import load_json
from app.llm import validate as v
from app.llm.port import Task
from app.models import (
    AIResult,
    Rendered,
    SafetyResult,
    Slot,
)
from app.safety.gate import help_lines

Lang = Literal["en", "hi", "pa"]
Mode = Literal["model", "template", "abstained", "blocked"]


@lru_cache(maxsize=1)
def copy_bank() -> dict[str, Any]:
    """The clause bank (`data/copy.json`)."""
    return load_json("copy.json")


def slot_text(slot: Slot) -> str:
    """Display text with unit for placeholder substitution."""
    if slot.format in ("decimal", "range") or (slot.format == "count" and slot.unit):
        return f"{slot.display} {slot.unit}"
    return slot.display


def fill(template: str, slots: Mapping[str, Slot]) -> tuple[str, tuple[str, ...]]:
    """Substitute `{placeholder}` names with server-rendered slot values.

    Raises:
        KeyError: if a placeholder has no slot (callers only render available clauses).
    """
    names = cast(dict[str, str], copy_bank()["placeholders"])
    used: list[str] = []

    def sub(match: re.Match[str]) -> str:
        """Replace one placeholder with its server-rendered slot text and record the slot."""
        slot = slots[names[match.group(1)]]
        used.append(slot.id)
        return slot_text(slot)

    return v.PLACEHOLDER.sub(sub, template), tuple(used)


def lang_text(entry: Mapping[str, Any], language: Lang) -> tuple[str, Lang]:
    """Clause text in the selected language; Punjabi strings are not shipped, so English."""
    if language == "hi":
        return str(entry["hi"]), "hi"
    return str(entry["en"]), "en"


def render_clause(
    section: str, clause: str, language: Lang, slots: Mapping[str, Slot], sources: Sequence[str]
) -> Rendered:
    """Render one clause-bank entry with its slots and sources."""
    entry = copy_bank()[section][clause]
    text, lang = lang_text(entry, language)
    filled, used = fill(text, slots)
    return Rendered(text=filled, lang=lang, slot_ids=used, source_ids=tuple(sources))


def safety_net(language: Lang, number: Slot) -> Rendered:
    """Closing line of every abstained or clarify answer: red flags mean call the help number."""
    return render_clause("ask", "safety_net", language, {number.id: number}, ("help.india",))


def render_message(message: str, language: Lang, slots: Mapping[str, Slot]) -> Rendered:
    """Render a validated model message; numbers come only from slots."""
    filled, used = fill(message, slots)
    lang: Lang = language
    return Rendered(text=filled, lang=lang, slot_ids=used, source_ids=())


def ai_result(
    task: Task,
    mode: Mode,
    reason: str | None,
    rendered: Sequence[Rendered],
    *,
    candidates: Sequence[str] = (),
    citations: Sequence[str] = (),
    slots: Sequence[Slot] = (),
    proposal: dict[str, str | list[str]] | None = None,
) -> AIResult:
    """Build one AI response with a fresh request ID."""
    return AIResult(
        task=task.value,
        mode=mode,
        reason=reason,
        candidate_ids=tuple(candidates),
        rendered=tuple(rendered),
        citations=tuple(citations),
        request_id=uuid.uuid4().hex,
        proposal=proposal,
        slots=tuple(slots),
    )


def blocked_result(task: Task, gate: SafetyResult) -> AIResult:
    """Emergency/urgent help (EN + HI) or the one clarification question; no provider call."""
    number = help_number_slot()
    if gate.question_id is not None:
        q = cast(dict[str, dict[str, str]], load_json("safety.json")["questions"])[gate.question_id]
        rendered = [
            Rendered(text=q["en"], lang="en", slot_ids=(), source_ids=()),
            Rendered(text=q["hi"], lang="hi", slot_ids=(), source_ids=()),
            safety_net("en", number),
            safety_net("hi", number),
        ]
        return ai_result(
            task,
            "blocked",
            f"safety_{gate.state}",
            rendered,
            candidates=(gate.question_id,),
            slots=(number,),
        )
    rendered = []
    for line in help_lines(gate.template_ids):
        rendered += [
            Rendered(text=line.en, lang="en", slot_ids=(number.id,), source_ids=line.source_ids),
            Rendered(text=line.hi, lang="hi", slot_ids=(number.id,), source_ids=line.source_ids),
        ]
    return ai_result(
        task,
        "blocked",
        f"safety_{gate.state}",
        rendered,
        candidates=gate.template_ids,
        slots=(number,),
    )
