"""The four bounded GenAI tasks with consent, safety-first gating, caching and template fallback.

Order inside every task: safety gate → deterministic preparation (plan, retrieval, facts) →
consent → daily budget → cache → one provider attempt → validation → render. Code owns every
number: the model only picks IDs and writes a placeholder-only `message`.
"""

from __future__ import annotations

import asyncio
import copy
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any, Literal

from pydantic import Field

from app.adapters.orders import claims_blanket_construction, resolve_order
from app.calculators import help_number_slot
from app.config import load_json, registry
from app.llm import validate as v
from app.llm.cache import AICache
from app.llm.facts import (
    ExplainInfo,
    PublicFacts,
    explain_inputs,
    public_facts,
    template_clauses,
    template_phrases,
)
from app.llm.port import Provider, Task, system_prompt
from app.llm.redact import allowlist_words, fence_untrusted, redact
from app.llm.render import (
    Lang,
    Mode,
    ai_result,
    blocked_result,
    copy_bank,
    lang_text,
    render_clause,
    render_message,
    safety_net,
)
from app.llm.trace import write_trace
from app.models import (
    AIResult,
    Consent,
    Id,
    Passage,
    PlanRequest,
    Rendered,
    SafetyFlags,
    SafetyResult,
    Slot,
    Strict,
    Ventilation,
)
from app.planner import build_plan, match_station
from app.retrieval.index import corpus, faq_disposition, faq_match, retrieve, topics
from app.safety.gate import assess_safety, help_lines

PROMPT_VERSION = "prompt-2026-11-28.1"
Focus = Literal["time", "meal", "trip", "room", "free"]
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


def narrowed_schema(task: Task, enums: Mapping[str, Sequence[str]]) -> dict[str, Any]:
    """The task's output schema with some enums cut down to what this one request offers.

    The validators stay as they are; the narrower schema only stops the model from choosing an
    ID the validators would reject anyway. An empty list leaves that enum unchanged.
    """
    out = copy.deepcopy(v.schema(task.value))
    for field_name, values in enums.items():
        if not values:
            continue
        node = out["properties"][field_name]
        node.get("items", node)["enum"] = list(values)
    return out


# ---------------------------------------------------------------- rendering and model requests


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


# ---------------------------------------------------------------- request bodies


class ProfileBody(Strict):
    """`POST /v1/ai/profile`: a short household description to interpret."""

    text: str = Field(min_length=1, max_length=500)
    language: Lang
    consent: Consent
    safety: SafetyFlags
    ventilation: Ventilation
    confirmed_fixed: tuple[Literal["pickup", "errand", "shift", "meal"], ...] = Field(
        default=(), max_length=12
    )
    revision: int = Field(ge=0)


class ExplainBody(Strict):
    """`POST /v1/ai/explain`: the server recomputes the plan from this request."""

    plan_request: PlanRequest
    focus: Focus
    consent: Consent


class AskBody(Strict):
    """`POST /v1/ai/ask`: a question, plus an optional untrusted pasted notice."""

    question: str = Field(min_length=1, max_length=500)
    pasted_notice: str | None = Field(default=None, max_length=1000)
    language: Lang
    locality: Id
    as_of: date
    consent: Consent
    safety: SafetyFlags | None = None
    ventilation: Ventilation = "unknown"


NoticeFact = Literal["local_pm", "order_asof", "free_action"]


class NoticeBody(Strict):
    """`POST /v1/ai/notice`: public facts only; no household field exists here.

    `include` lists the optional facts the secretary ticked; None keeps all of them. The date
    label and where-to-verify line are always included.
    """

    as_of: date
    locality: Id
    language: Lang
    consent: Consent
    safety: SafetyFlags | None = None
    ventilation: Ventilation = "unknown"
    include: tuple[NoticeFact, ...] | None = Field(default=None, max_length=3)


AIBody = ProfileBody | ExplainBody | AskBody | NoticeBody


# ---------------------------------------------------------------- service


# How a provider failure is reported in /v1/status (G-3): timeouts, transport or HTTP errors,
# and everything else (truncated, refused, malformed or rejected by a validator).
TIMEOUT_REASONS = frozenset({"timeout"})
HTTP_REASONS = frozenset({"http_error", "auth_error", "provider_rate_limited", "transport_error"})
ProviderOutcomeKind = Literal["ok", "http_error", "timeout", "validation_fallback"]


@dataclass(frozen=True)
class ProviderOutcome:
    """The result of the most recent real provider call, for `GET /v1/status`."""

    outcome: ProviderOutcomeKind
    reason: str | None
    at: datetime

    def as_dict(self) -> dict[str, str | None]:
        """JSON form: reason codes only, never a key, prompt or model text."""
        return {"outcome": self.outcome, "reason": self.reason, "at": self.at.isoformat()}


def classify_outcome(result: AIResult | None, failure: str | None) -> ProviderOutcomeKind:
    """Map one provider call to ok / http_error / timeout / validation_fallback."""
    if failure in TIMEOUT_REASONS:
        return "timeout"
    if failure in HTTP_REASONS:
        return "http_error"
    if failure is None and result is not None and result.mode == "model":
        return "ok"
    return "validation_fallback"


@dataclass(slots=True)
class Budget:
    """Daily provider-call cap; the day is supplied by the caller (no hidden clock)."""

    cap: int
    day: date | None = None
    used: int = 0

    def take(self, today: date) -> bool:
        """Reserve one call for `today`; False when the cap is reached."""
        if self.day != today:
            self.day, self.used = today, 0
        if self.used >= self.cap:
            return False
        self.used += 1
        return True


class AIService:
    """Runs the four tasks. `dispatches` counts real provider calls (for efficiency tests)."""

    def __init__(
        self,
        provider: Provider,
        cache: AICache,
        today: Callable[[], date] = date.today,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
        daily_cap: int | None = None,
        trace_dir: Path | None = None,
    ) -> None:
        """Bind provider, cache, daily budget, clock and global concurrency limit.

        `daily_cap` comes from settings (`DAILY_LLM_CALLS`); without it the registry value holds.
        `trace_dir` (development only, `AI_TRACE_DIR`) records each provider call's redacted
        request and validated reply for the demo video; it is off unless set.
        """
        self.trace_dir = trace_dir
        self.provider = provider
        self.cache = cache
        self.today = today
        self.clock = clock
        cap = daily_cap if daily_cap is not None else registry().int("daily_llm_calls")
        self.budget = Budget(cap=cap)
        self.semaphore = asyncio.Semaphore(registry().int("llm_concurrency"))
        self.dispatches = 0
        self.last_provider: ProviderOutcome | None = None

    def screen(self, body: AIBody) -> SafetyResult:
        """The deterministic safety pre-check a task runs first (no provider, no cache)."""
        if isinstance(body, AskBody):
            gate = assess_safety(body.safety, body.question, body.ventilation)
            if gate.state == "clear" and body.pasted_notice:
                gate = assess_safety(body.safety, body.pasted_notice, body.ventilation)
            return gate
        if isinstance(body, ProfileBody):
            return assess_safety(body.safety, body.text, body.ventilation)
        if isinstance(body, ExplainBody):
            profile = body.plan_request.profile
            return assess_safety(profile.safety, "", profile.ventilation)
        return assess_safety(body.safety, "", body.ventilation)

    # ---------------------------------------------------------- shared

    def _versions(self) -> dict[str, str]:
        return {
            "prompt": PROMPT_VERSION,
            "constants": registry().version,
            "corpus": corpus().version,
            "copy": str(copy_bank()["version"]),
            "orders": str(load_json("orders.json")["version"]),
            "provider": self.provider.name,
            "model": self.provider.model,
        }

    def _record(self, result: AIResult | None, failure: str | None) -> None:
        """Remember how the last real provider call ended (shown by /v1/status)."""
        reason = failure if failure is not None else (result.reason if result else None)
        self.last_provider = ProviderOutcome(
            classify_outcome(result, failure), reason, self.clock()
        )

    def _remote_allowed(self, consent: Consent) -> str | None:
        """Reason the provider may not be used, or None."""
        if not (consent.adult_managed and consent.allow_remote):
            return "no_consent"
        if self.provider.name == "disabled":
            return "provider_disabled"
        return None

    async def _call(
        self,
        task: Task,
        payload: dict[str, Any],
        key: str,
        partition: str,
        on_candidate: Callable[[dict[str, Any]], AIResult],
        fallback: Callable[[str], AIResult],
        schema: dict[str, Any] | None = None,
    ) -> AIResult:
        """Cache lookup, budget, one provider attempt, validation via `on_candidate`.

        `schema` narrows the task's output schema to this request (default: the full schema).
        """
        output_schema = schema if schema is not None else v.schema(task.value)

        async def compute() -> AIResult:
            """Run the provider once within the daily budget and validate its candidate."""
            if not self.budget.take(self.today()):
                return fallback("daily_cap")
            async with self.semaphore:
                self.dispatches += 1
                candidate = await self.provider.generate(
                    task, system_prompt(task), payload, output_schema
                )
            if not candidate.ok or candidate.data is None:
                failure = candidate.reason or "provider_failed"
                self._record(None, failure)
                result = fallback(failure)
            else:
                result = on_candidate(candidate.data)
                self._record(result, None)
            if self.trace_dir is not None:
                write_trace(
                    self.trace_dir,
                    task.value,
                    system_prompt(task),
                    payload,
                    candidate.data if candidate.ok else None,
                    result,
                )
            return result

        result, _hit = await self.cache.get_or_compute(key, partition, compute)
        return result

    # ---------------------------------------------------------- (a) profile

    async def profile(self, body: ProfileBody, partition: str) -> AIResult:
        """Interpret a description into a proposal the adult must confirm."""
        gate = assess_safety(body.safety, body.text, body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.PROFILE, gate)

        def fallback(reason: str) -> AIResult:
            """The checked template for this task, with the reason the model was not used."""
            return ai_result(Task.PROFILE, "template", reason, ())

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        redacted, confident = redact(body.text)
        if not confident:
            return fallback("redaction_unconfident")
        payload = {
            "description": allowlist_words(redacted),
            "confirmed_fixed": list(body.confirmed_fixed),
            "language_hint": body.language,
        }

        def accept(data: dict[str, Any]) -> AIResult:
            """Validate a model candidate; any rule broken falls back to the template."""
            problem = v.check_profile(data, body.confirmed_fixed)
            if problem is not None:
                return fallback(problem)
            proposal = {
                k: data[k]
                for k in (
                    "language",
                    "fixed",
                    "flexible",
                    "fuel",
                    "room",
                    "budget",
                    "reason",
                    "clarify",
                )
            }
            return ai_result(
                Task.PROFILE, "model", None, (), candidates=data["evidence"], proposal=proposal
            )

        key = self.cache.key(
            {
                "task": "profile",
                "partition": partition,
                "payload": payload,
                "revision": body.revision,
                **self._versions(),
            }
        )
        return await self._call(Task.PROFILE, payload, key, partition, accept, fallback)

    # ---------------------------------------------------------- (b) explain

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

    # ---------------------------------------------------------- (c) ask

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

    # ---------------------------------------------------------- (d) notice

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
