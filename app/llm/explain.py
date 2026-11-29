"""Explain: the server-recomputed plan explained with locked numbers.

The model may only pick phrases of the requested focus and write a placeholder-only message;
every number comes from the plan's own slots.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from app.llm import validate as v
from app.llm.core import ExplainBody, Focus, TaskCore, narrowed_schema
from app.llm.facts import ExplainInfo, explain_inputs, template_phrases
from app.llm.port import Task
from app.llm.render import Lang, Mode, ai_result, blocked_result, render_clause, render_message
from app.models import AIResult, Slot
from app.planner import build_plan

# Phrases whose numbers the family-facing message must carry (zero states live in the clauses).
HEADLINE_PHRASES = frozenset({"compare_contact", "trip_saved", "meal_compare", "size_room"})
ALIASES: Mapping[str, str] = {
    "obs_av": "obs.av.nov",
    "ef_meal": "ef.meal",
    "ef_car": "ef.car",
    "room_epa": "room.epa",
    "health_india": "health.india",
    "inputs": "input.demo",
    "obs_live": "obs.live",
    "cams_model": "cams.model",
}


def _render_explain(
    phrases: Sequence[str],
    message: str | None,
    mode: Mode,
    reason: str | None,
    language: Lang,
    info: ExplainInfo,
    plan_slots: tuple[Slot, ...],
) -> AIResult:
    """Render chosen Explain phrases (the message, if any, first) with the plan's slots."""
    slots = {s.id: s for s in plan_slots}
    citations = sorted({c for p in phrases for c in info.citation_map[p]})
    lines = [
        render_clause("explain", p, language, slots, [ALIASES[c] for c in info.citation_map[p]])
        for p in phrases
    ]
    if message is not None:
        lines.insert(0, render_message(message, language, slots))
    return ai_result(
        Task.EXPLAIN,
        mode,
        reason,
        lines,
        candidates=phrases,
        citations=[ALIASES[c] for c in citations],
        slots=plan_slots,
    )


def _explain_request(
    focus: Focus, info: ExplainInfo, fixed_events: Sequence[str], language: Lang
) -> tuple[dict[str, Any], dict[str, Any]]:
    """The model's payload and narrowed schema for one Explain focus."""
    # AI-01: offer only the phrases of the requested focus (the live model picked emissions
    # phrases for a time focus: `phrase_off_focus`), with each phrase's citations and the
    # placeholders its message must carry, so every validator rule is answerable.
    in_focus = v.EXPLAIN_FOCUS[focus]
    offered = sorted(info.available & in_focus)
    cited = {p: sorted(info.citation_map[p]) for p in offered}
    payload = {
        "focus_requested": focus,
        "available_phrases": offered,
        "signalled_phrases": sorted(info.required & in_focus),
        "phrase_citations": cited,
        "message_placeholders": {
            p: sorted(info.phrase_placeholders[p]) for p in offered if p in HEADLINE_PHRASES
        },
        "states": info.states,
        "fixed_events": list(fixed_events),
        "language": language,
        "placeholders": sorted(info.placeholders),
    }
    schema = narrowed_schema(
        Task.EXPLAIN,
        {
            "focus": [focus],
            "phrases": offered,
            "citations": sorted({c for cs in cited.values() for c in cs}),
        },
    )
    return payload, schema


class ExplainTask(TaskCore):
    """The Explain task, mixed into AIService."""

    async def explain(self, body: ExplainBody, partition: str) -> AIResult:
        """Explain the server-recomputed plan with locked numbers."""
        plan = build_plan(body.plan_request)
        if plan.safety != "clear":
            return blocked_result(Task.EXPLAIN, plan.safety_result)
        language = body.plan_request.context.language
        info = explain_inputs(plan)

        def render(
            phrases: Sequence[str], message: str | None, mode: Mode, reason: str | None
        ) -> AIResult:
            """Render the chosen phrases with the plan's slots and their sources."""
            return _render_explain(phrases, message, mode, reason, language, info, plan.slots)

        def fallback(reason: str) -> AIResult:
            """The checked template for this task, with the reason the model was not used."""
            return render(template_phrases(body.focus, info), None, "template", reason)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        payload, schema = _explain_request(body.focus, info, plan.fixed_events, language)

        def accept(data: dict[str, Any]) -> AIResult:
            """Validate a model candidate; any rule broken falls back to the template."""
            problem = v.check_explain(data, info.available, info.required, info.citation_map)
            if problem is None:
                required = {
                    p
                    for ph in data["phrases"]
                    if ph in HEADLINE_PHRASES
                    for p in info.phrase_placeholders[ph]
                }
                problem = v.check_message(data["message"], language, info.placeholders, required)
            if problem is not None:
                return fallback(problem)
            return render(data["phrases"], data["message"], "model", None)

        key = self.cache.key(
            {
                "task": "explain",
                "partition": partition,
                "profile": body.plan_request.profile.model_dump(mode="json"),
                "scenario": body.plan_request.context.model_dump(mode="json"),
                "payload": payload,
                **self._versions(),
            }
        )
        return await self._call(Task.EXPLAIN, payload, key, partition, accept, fallback, schema)
