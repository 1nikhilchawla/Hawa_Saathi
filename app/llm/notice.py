"""Notice: a public RWA notice drafted from approved public facts only.

No household field exists in the request; the model may only pick clauses and facts supplied for
this notice and write a placeholder-only message, which is screened for blanket claims.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from app.adapters.orders import claims_blanket_construction
from app.llm import validate as v
from app.llm.core import NoticeBody, TaskCore, narrowed_schema
from app.llm.facts import PublicFacts, public_facts
from app.llm.port import Task
from app.llm.render import (
    Lang,
    Mode,
    ai_result,
    blocked_result,
    copy_bank,
    lang_text,
    render_clause,
    render_message,
)
from app.models import AIResult, Rendered
from app.safety.gate import assess_safety


def _render_notice(
    clauses: Sequence[str],
    headline: str,
    message: str | None,
    mode: Mode,
    reason: str | None,
    language: Lang,
    facts: PublicFacts,
) -> AIResult:
    """Render a notice: the headline, the message if any, then each clause with its sources."""
    slots = {s.id: s for s in facts.slots}
    text, lang = lang_text(copy_bank()["headlines"][headline], language)
    lines = [Rendered(text=text, lang=lang, slot_ids=(), source_ids=())]
    if message is not None:
        lines.append(render_message(message, language, slots))
    for clause in clauses:
        bank_id = facts.bank_ids.get(clause, clause)
        lines.append(
            render_clause("notice", bank_id, language, slots, facts.sources.get(clause, ()))
        )
    cited = sorted({s for c in clauses for s in facts.sources.get(c, ())})
    return ai_result(
        Task.NOTICE,
        mode,
        reason,
        lines,
        candidates=[headline, *clauses],
        citations=cited,
        slots=facts.slots,
    )


def _notice_request(facts: PublicFacts, language: Lang) -> tuple[dict[str, Any], dict[str, Any]]:
    """The model's payload and narrowed schema for one notice."""
    # AI-01: each fact names the placeholders its clause needs in the message, and the schema
    # offers only the clauses and facts supplied for this notice.
    payload = {
        "mode": "archive" if facts.replay else "latest",
        "facts": [
            {
                "alias": f,
                "clause": c,
                "placeholders": sorted(facts.clause_placeholders[c]),
            }
            for c, f in facts.available.items()
        ],
        "language": language,
        "placeholders": sorted(facts.placeholders),
    }
    schema = narrowed_schema(
        Task.NOTICE,
        {"clauses": list(facts.available), "facts": list(facts.available.values())},
    )
    return payload, schema


class NoticeTask(TaskCore):
    """The RWA notice task, mixed into AIService."""

    async def notice(self, body: NoticeBody, partition: str) -> AIResult:
        """Draft a public RWA notice from approved public facts only."""
        gate = assess_safety(body.safety, "", body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.NOTICE, gate)
        facts = public_facts(body.as_of, body.locality, self.clock())
        if body.include is not None:
            facts = facts.only(body.include)
        language = body.language

        def render(
            clauses: Sequence[str],
            headline: str,
            message: str | None,
            mode: Mode,
            reason: str | None,
        ) -> AIResult:
            """Render the chosen clauses with the facts' slots and their sources."""
            return _render_notice(clauses, headline, message, mode, reason, language, facts)

        def fallback(reason: str) -> AIResult:
            """The checked template for this task, with the reason the model was not used."""
            return render(facts.template_clauses, facts.template_headline, None, "template", reason)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        payload, schema = _notice_request(facts, language)

        def accept(data: dict[str, Any]) -> AIResult:
            """Validate a model candidate; any rule broken falls back to the template."""
            if claims_blanket_construction(data.get("message", "")):
                return fallback("blanket_construction")
            problem = v.check_notice(data, list(facts.available.values()), facts.replay)
            if problem is None:
                required = {p for c in data["clauses"] for p in facts.clause_placeholders[c]}
                problem = v.check_message(
                    data["message"], language, facts.placeholders, required, v.notice_deny()
                )
            if problem is not None:
                return fallback(problem)
            return render(data["clauses"], data["headline"], data["message"], "model", None)

        key = self.cache.key(
            {
                "task": "notice",
                "partition": "public",
                "facts": facts.fingerprint,
                "language": language,
                **self._versions(),
            }
        )
        return await self._call(Task.NOTICE, payload, key, "public", accept, fallback, schema)
