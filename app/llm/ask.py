"""Ask: a grounded answer from at most three vetted passages, or an abstention.

Medicine questions and reviewed FAQ entries answer from fixed text; school and construction
questions answer from the order in force or abstain; everything else is grounded in retrieved
passages, where the model may only pick approved clauses.
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from datetime import date
from typing import Any

from app.adapters.orders import claims_blanket_construction, resolve_order
from app.calculators import help_number_slot
from app.llm import validate as v
from app.llm.core import AskBody, TaskCore
from app.llm.facts import template_clauses
from app.llm.port import Task
from app.llm.redact import fence_untrusted
from app.llm.render import (
    Lang,
    Mode,
    ai_result,
    blocked_result,
    copy_bank,
    render_clause,
    safety_net,
)
from app.models import AIResult, Passage, Rendered, Slot
from app.planner import match_station
from app.retrieval.index import faq_disposition, faq_match, retrieve, topics
from app.safety.gate import assess_safety, help_lines


def _medicine_answer(language: Lang, number: Slot) -> AIResult:
    """A medicine question: the fixed advice line with the help number; never the model."""
    line = help_lines(("medicine",))[0]
    rendered = Rendered(
        text=line.hi if language == "hi" else line.en,
        lang="hi" if language == "hi" else "en",
        slot_ids=(number.id,),
        source_ids=line.source_ids,
    )
    return ai_result(
        Task.ASK,
        "template",
        "medicine_fixed",
        [rendered],
        candidates=("medicine",),
        slots=(number,),
    )


def _faq_answer(faq: str, language: Lang, number: Slot) -> AIResult:
    """A reviewed FAQ entry; an entry that does not answer adds the red-flag line."""
    entry = copy_bank()["faq"][faq]
    mode: Mode = "template" if faq_disposition(faq) == "answer" else "abstained"
    rendered = [render_clause("faq", faq, language, {number.id: number}, entry["source_ids"])]
    if mode == "abstained":
        rendered.append(safety_net(language, number))
    return ai_result(
        Task.ASK,
        mode,
        "faq_fixed",
        rendered,
        candidates=(faq,),
        citations=entry["source_ids"],
        slots=(number,),
    )


def _render_ask(
    clauses: Sequence[str],
    mode: Mode,
    reason: str | None,
    language: Lang,
    slots: Mapping[str, Slot],
    by_id: Mapping[str, Passage],
) -> AIResult:
    """Render chosen Ask clauses, each cited to the passage it came from."""
    lines = [
        render_clause("ask", c, language, slots, [by_id[v.ASK_PASSAGE[c]].source_id])
        for c in clauses
    ]
    return ai_result(
        Task.ASK,
        mode,
        reason,
        lines,
        candidates=[*clauses, *sorted({v.ASK_PASSAGE[c] for c in clauses})],
        citations=sorted({by_id[v.ASK_PASSAGE[c]].source_id for c in clauses}),
    )


class AskTask(TaskCore):
    """The Ask task, mixed into AIService."""

    async def ask(self, body: AskBody, partition: str) -> AIResult:
        """Grounded answer from at most three vetted passages, or an abstention.

        The question and any pasted notice are both screened by the safety gate first; a hazard
        in either one returns help with no provider call.
        """
        gate = assess_safety(body.safety, body.question, body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.ASK, gate)
        if body.pasted_notice:
            notice_gate = assess_safety(body.safety, body.pasted_notice, body.ventilation)
            if notice_gate.state != "clear":
                return blocked_result(Task.ASK, notice_gate)
        language = body.language
        number = help_number_slot()
        if gate.medicine:
            return _medicine_answer(language, number)
        faq = faq_match(body.question)
        if faq is not None:
            return _faq_answer(faq, language, number)
        _station, _state, jurisdiction = match_station(body.locality)
        question_topics = topics(body.question)
        if "school" in question_topics:
            return self._abstain(language, "school_needs_circular")
        if "construction" in question_topics:
            return self._construction_answer(body.as_of, jurisdiction, language)
        passages = retrieve(body.question, jurisdiction, body.as_of)
        if not passages:
            return self._abstain(language, "no_relevant_passage")
        return await self._grounded(body, passages, question_topics, number, partition)

    async def _grounded(
        self,
        body: AskBody,
        passages: Sequence[Passage],
        question_topics: frozenset[str],
        number: Slot,
        partition: str,
    ) -> AIResult:
        """Answer from the retrieved passages: the model picks clauses, or the template does."""
        language = body.language
        slots = {number.id: number}
        by_id = {p.id: p for p in passages}

        def fallback(reason: str) -> AIResult:
            """The checked template for this task, with the reason the model was not used."""
            clauses = template_clauses(passages, question_topics)
            return _render_ask(clauses, "template", reason, language, slots, by_id)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        notice = None if body.pasted_notice is None else fence_untrusted(body.pasted_notice)
        payload = {
            "question_topics": sorted(question_topics),
            "passages": [
                {"id": p.id, "summary": p.summary, "claims": list(p.approved_claim_ids)}
                for p in passages
            ],
            "untrusted_pasted_notice": notice,
        }

        def accept(data: dict[str, Any]) -> AIResult:
            """Validate a model candidate; any rule broken falls back to the template."""
            problem = v.check_ask(data, [p.id for p in passages])
            if problem is not None:
                return fallback(problem)
            if data["disposition"] == "abstain":
                return self._abstain(language, "model_abstained", mode="abstained")
            answer = _render_ask(data["clauses"], "model", None, language, slots, by_id)
            if claims_blanket_construction(" ".join(line.text for line in answer.rendered)):
                return fallback("blanket_construction")
            return answer

        key = self.cache.key(
            {
                "task": "ask",
                "partition": partition,
                "payload": payload,
                "as_of": body.as_of.isoformat(),
                "language": language,
                **self._versions(),
            }
        )
        return await self._call(Task.ASK, payload, key, partition, accept, fallback)

    def _construction_answer(self, as_of: date, jurisdiction: str, language: Lang) -> AIResult:
        """Answer a construction question from the order in force that day.

        It gives any retained direction and where to read what they allow. Every line is a fixed
        clause with server slots, so no answer can claim that all construction may resume, and
        nothing the build has not read is summarised.
        """
        order = resolve_order(jurisdiction, as_of)
        if order.status not in ("stage_active", "stage_revoked"):
            return self._abstain(language, "no_relevant_passage")
        slots = {s.id: s for s in order.slots}
        governing = order.order_ids[-1]
        clause = "order_asof" if order.status == "stage_active" else "order_revoked"
        lines = [render_clause("notice", clause, language, slots, [governing])]
        cited = {governing}
        scoped = [s for s in order.slots if s.id == "order.scoped_date"]
        if scoped:
            lines.append(
                render_clause("notice", "scoped_direction", language, slots, [scoped[0].source_id])
            )
            cited.add(scoped[0].source_id)
        lines.append(render_clause("ask", "construction_check", language, {}, [governing]))
        return ai_result(
            Task.ASK,
            "template",
            "construction_order",
            lines,
            candidates=(clause, "construction_check"),
            citations=sorted(cited),
            slots=order.slots,
        )

    def _abstain(self, language: Lang, reason: str, mode: Mode = "abstained") -> AIResult:
        """The reviewed sources do not answer: say so, then the red-flag line with the number."""
        number = help_number_slot()
        line = render_clause("ask", "insufficient", language, {}, ())
        return ai_result(
            Task.ASK,
            mode,
            reason,
            [line, safety_net(language, number)],
            candidates=("insufficient",),
            slots=(number,),
        )
