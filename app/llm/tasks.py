"""The four bounded GenAI tasks with consent, safety-first gating, caching and template fallback.

Order inside every task: safety gate → deterministic preparation (plan, retrieval, facts) →
consent → daily budget → cache → one provider attempt → validation → render. Code owns every
number: the model only picks IDs and writes a placeholder-only `message`.
"""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import re
import time
import unicodedata
import uuid
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date
from functools import lru_cache
from typing import Any, Literal, cast

from pydantic import Field

from app.adapters.archive import load_archive
from app.adapters.orders import load_orders, resolve_order
from app.calculators import help_number_slot, text_slot
from app.config import load_json, registry
from app.llm import validate as v
from app.llm.port import Provider, Task, system_prompt
from app.models import (
    AIResult,
    Consent,
    Id,
    Plan,
    PlanRequest,
    Rendered,
    SafetyFlags,
    SafetyResult,
    Slot,
    Strict,
    Ventilation,
    decimal_text,
)
from app.planner import build_plan, match_station, replay_plan
from app.retrieval.index import corpus, faq_disposition, faq_match, retrieve, topics
from app.safety.gate import assess_safety, help_lines

Lang = Literal["en", "hi", "pa"]
Mode = Literal["model", "template", "abstained", "blocked"]
PROMPT_VERSION = "prompt-2026-11-22.1"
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
    focus: Literal["time", "meal", "trip", "room", "free"]
    consent: Consent


class AskBody(Strict):
    """`POST /v1/ai/ask`: a question, plus an optional untrusted pasted notice."""

    question: str = Field(min_length=1, max_length=500)
    pasted_notice: str | None = Field(default=None, max_length=1000)
    language: Lang
    locality: Id
    as_of: date
    consent: Consent
    safety: SafetyFlags
    ventilation: Ventilation


class NoticeBody(Strict):
    """`POST /v1/ai/notice`: public facts only; no household field exists here."""

    as_of: date
    locality: Id
    language: Lang
    consent: Consent
    safety: SafetyFlags
    ventilation: Ventilation


# ---------------------------------------------------------------- cache (§8.7)


@dataclass(slots=True)
class _Entry:
    expires: float
    partition: str
    result: AIResult


@dataclass(slots=True)
class AICache:
    """HMAC-keyed TTL + LRU cache with single-flight and per-partition reset generations."""

    secret: bytes
    clock: Callable[[], float] = time.monotonic
    entries: OrderedDict[str, _Entry] = field(default_factory=OrderedDict)
    inflight: dict[str, asyncio.Future[AIResult]] = field(default_factory=dict)
    generations: dict[str, int] = field(default_factory=dict)

    def key(self, parts: Mapping[str, Any]) -> str:
        """HMAC-SHA256 over canonical sorted JSON."""
        canonical = json.dumps(parts, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
        return hmac.new(self.secret, canonical.encode("utf-8"), hashlib.sha256).hexdigest()

    def _get(self, key: str) -> AIResult | None:
        entry = self.entries.get(key)
        if entry is None:
            return None
        if entry.expires <= self.clock():
            del self.entries[key]
            return None
        self.entries.move_to_end(key)
        return entry.result

    async def get_or_compute(
        self, key: str, partition: str, compute: Callable[[], Awaitable[AIResult]]
    ) -> tuple[AIResult, bool]:
        """Return (result, hit). Concurrent misses for one key share a single computation."""
        cached = self._get(key)
        if cached is not None:
            return cached, True
        pending = self.inflight.get(key)
        if pending is not None:
            return await asyncio.shield(pending), True
        generation = self.generations.get(partition, 0)
        future: asyncio.Future[AIResult] = asyncio.get_running_loop().create_future()
        self.inflight[key] = future
        try:
            result = await compute()
        except BaseException as exc:
            future.set_exception(exc)
            future.exception()
            raise
        finally:
            self.inflight.pop(key, None)
        future.set_result(result)
        if self.generations.get(partition, 0) == generation and result.mode == "model":
            ttl = registry().int("ai_cache_ttl") * registry().dec("min_per_hour")
            self.entries[key] = _Entry(self.clock() + float(ttl), partition, result)
            while len(self.entries) > registry().int("ai_cache_size"):
                self.entries.popitem(last=False)
        return result, False

    def reset(self, partition: str) -> None:
        """Erase a partition's entries; later writes from the old generation are rejected."""
        self.generations[partition] = self.generations.get(partition, 0) + 1
        for key in [k for k, e in self.entries.items() if e.partition == partition]:
            del self.entries[key]


# ---------------------------------------------------------------- redaction (task a)

EMAIL = re.compile(r"\S+@\S+")
URL = re.compile(r"https?://\S+|www\.\S+", re.IGNORECASE)
NAME_CUE = re.compile(
    r"\b(?:mr|mrs|ms|dr|shri|smt|my name is|mera naam|naam|name is|called)\.?\s+"
    r"(\S+(?:\s+[A-Z]\S*)?)",
    re.IGNORECASE,
)
SCHOOL = re.compile(r"((?:[A-Z][\w'.]*\s+)+(?:School|Vidyalaya|Academy|Convent)\b(?:\s+School)?)")
ADDRESS = re.compile(
    r"\b(?:house|flat|h\.?\s?no|sector|block|gali|lane|road|marg|pocket)\.?\s+\S+", re.IGNORECASE
)
ALLOWED_CAPITALS = frozenset({"I", "LPG", "CNG", "RWA", "GRAP", "HEPA", "PNG", "OK"})


@lru_cache(maxsize=1)
def _health_phrases() -> tuple[str, ...]:
    """Health words that must never leave the device unredacted."""
    doc = load_json("safety.json")
    terms = cast(dict[str, list[str]], doc["terms"])
    cats = (
        "illness",
        "blue_lips",
        "cant_speak",
        "chest_pain",
        "severe_breathing",
        "fast_breathing",
        "breathless",
        "medicine",
    )
    return tuple(sorted({p for c in cats for p in terms[c]}, key=len, reverse=True))


def redact(text: str) -> tuple[str, bool]:
    """Replace names, contacts, addresses, school names, numbers and health terms.

    Returns the redacted text and whether redaction is confident. A capitalised word in the
    middle of a sentence that is not a known acronym is treated as a possible name, so the
    caller falls back to the manual form rather than sending it.
    """
    out = unicodedata.normalize("NFKC", text)
    out = URL.sub("[URL]", out)
    out = EMAIL.sub("[EMAIL]", out)
    out = SCHOOL.sub("[SCHOOL] ", out)
    out = NAME_CUE.sub(lambda m: m.group(0)[: m.start(1) - m.start(0)] + "[NAME]", out)
    out = ADDRESS.sub("[ADDRESS]", out)
    out = "".join("#" if unicodedata.category(ch) == "Nd" else ch for ch in out)
    out = re.sub(r"#+(?:[\s:.\-]*#+)*", "[NUM]", out)
    for phrase in _health_phrases():
        out = re.sub(rf"(?<!\w){re.escape(phrase)}(?!\w)", "[HEALTH]", out, flags=re.IGNORECASE)
    confident = True
    for sentence in re.split(r"[.!?।]\s*", out):
        words = sentence.split()
        for word in words[1:]:
            bare = word.strip(",;:'\"()")
            if bare and bare[0].isupper() and bare.isalpha() and bare not in ALLOWED_CAPITALS:
                confident = False
    return " ".join(out.split()), confident


# ---------------------------------------------------------------- rendering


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
        slot = slots[names[match.group(1)]]
        used.append(slot.id)
        return slot_text(slot)

    return v.PLACEHOLDER.sub(sub, template), tuple(used)


def _lang_text(entry: Mapping[str, Any], language: Lang) -> tuple[str, Lang]:
    """Clause text in the selected language; Punjabi strings are not shipped, so English."""
    if language == "hi":
        return str(entry["hi"]), "hi"
    return str(entry["en"]), "en"


def render_clause(
    section: str, clause: str, language: Lang, slots: Mapping[str, Slot], sources: Sequence[str]
) -> Rendered:
    """Render one clause-bank entry with its slots and sources."""
    entry = copy_bank()[section][clause]
    text, lang = _lang_text(entry, language)
    filled, used = fill(text, slots)
    return Rendered(text=filled, lang=lang, slot_ids=used, source_ids=tuple(sources))


def render_message(message: str, language: Lang, slots: Mapping[str, Slot]) -> Rendered:
    """Render a validated model message; numbers come only from slots."""
    filled, used = fill(message, slots)
    lang: Lang = language
    return Rendered(text=filled, lang=lang, slot_ids=used, source_ids=())


def _result(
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
        ]
        return _result(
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
    return _result(
        task,
        "blocked",
        f"safety_{gate.state}",
        rendered,
        candidates=gate.template_ids,
        slots=(number,),
    )


# ---------------------------------------------------------------- service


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
        self, provider: Provider, cache: AICache, today: Callable[[], date] = date.today
    ) -> None:
        """Bind provider, cache, daily budget and global concurrency limit."""
        self.provider = provider
        self.cache = cache
        self.today = today
        self.budget = Budget(cap=registry().int("daily_llm_calls"))
        self.semaphore = asyncio.Semaphore(registry().int("llm_concurrency"))
        self.dispatches = 0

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
    ) -> AIResult:
        """Cache lookup, budget, one provider attempt, validation via `on_candidate`."""

        async def compute() -> AIResult:
            if not self.budget.take(self.today()):
                return fallback("daily_cap")
            async with self.semaphore:
                self.dispatches += 1
                candidate = await self.provider.generate(
                    task, system_prompt(task), payload, v.schema(task.value)
                )
            if not candidate.ok or candidate.data is None:
                return fallback(candidate.reason or "provider_failed")
            return on_candidate(candidate.data)

        result, _hit = await self.cache.get_or_compute(key, partition, compute)
        return result

    # ---------------------------------------------------------- (a) profile

    async def profile(self, body: ProfileBody, partition: str) -> AIResult:
        """Interpret a description into a proposal the adult must confirm."""
        gate = assess_safety(body.safety, body.text, body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.PROFILE, gate)

        def fallback(reason: str) -> AIResult:
            return _result(Task.PROFILE, "template", reason, ())

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        redacted, confident = redact(body.text)
        if not confident:
            return fallback("redaction_unconfident")
        payload = {
            "description": redacted,
            "confirmed_fixed": list(body.confirmed_fixed),
            "language_hint": body.language,
        }

        def accept(data: dict[str, Any]) -> AIResult:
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
            return _result(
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
        slots = {s.id: s for s in plan.slots}

        def render(
            phrases: Sequence[str], message: str | None, mode: Mode, reason: str | None
        ) -> AIResult:
            citations = sorted({c for p in phrases for c in info.citation_map[p]})
            lines = [
                render_clause(
                    "explain", p, language, slots, [ALIASES[c] for c in info.citation_map[p]]
                )
                for p in phrases
            ]
            if message is not None:
                lines.insert(0, render_message(message, language, slots))
            return _result(
                Task.EXPLAIN,
                mode,
                reason,
                lines,
                candidates=phrases,
                citations=[ALIASES[c] for c in citations],
                slots=plan.slots,
            )

        def fallback(reason: str) -> AIResult:
            return render(template_phrases(body.focus, info), None, "template", reason)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        payload = {
            "focus_requested": body.focus,
            "available_phrases": sorted(info.available),
            "signalled_phrases": sorted(info.required),
            "states": info.states,
            "fixed_events": list(plan.fixed_events),
            "language": language,
            "placeholders": sorted(info.placeholders),
            "citation_aliases": sorted({c for cs in info.citation_map.values() for c in cs}),
        }

        def accept(data: dict[str, Any]) -> AIResult:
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
        return await self._call(Task.EXPLAIN, payload, key, partition, accept, fallback)

    # ---------------------------------------------------------- (c) ask

    async def ask(self, body: AskBody, partition: str) -> AIResult:
        """Grounded answer from at most three vetted passages, or an abstention."""
        gate = assess_safety(body.safety, body.question, body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.ASK, gate)
        language = body.language
        number = help_number_slot()
        slots = {number.id: number}
        if gate.medicine:
            line = help_lines(("medicine",))[0]
            text = line.hi if language == "hi" else line.en
            return _result(
                Task.ASK,
                "template",
                "medicine_fixed",
                [
                    Rendered(
                        text=text,
                        lang="hi" if language == "hi" else "en",
                        slot_ids=(number.id,),
                        source_ids=line.source_ids,
                    )
                ],
                candidates=("medicine",),
                slots=(number,),
            )
        faq = faq_match(body.question)
        if faq is not None:
            entry = copy_bank()["faq"][faq]
            mode: Mode = "template" if faq_disposition(faq) == "answer" else "abstained"
            rendered = render_clause("faq", faq, language, slots, entry["source_ids"])
            return _result(
                Task.ASK,
                mode,
                "faq_fixed",
                [rendered],
                candidates=(faq,),
                citations=entry["source_ids"],
                slots=(number,),
            )
        _station, _state, jurisdiction = match_station(body.locality)
        question_topics = topics(body.question)
        if "school" in question_topics:
            return self._abstain(language, "school_needs_circular")
        passages = retrieve(body.question, jurisdiction, body.as_of)
        if not passages:
            return self._abstain(language, "no_relevant_passage")
        retrieved = [p.id for p in passages]
        by_id = {p.id: p for p in passages}

        def render(clauses: Sequence[str], mode: Mode, reason: str | None) -> AIResult:
            lines = []
            for clause in clauses:
                pid = v.ASK_PASSAGE[clause]
                lines.append(render_clause("ask", clause, language, slots, [by_id[pid].source_id]))
            cited = sorted({by_id[v.ASK_PASSAGE[c]].source_id for c in clauses})
            return _result(
                Task.ASK,
                mode,
                reason,
                lines,
                candidates=[*clauses, *sorted({v.ASK_PASSAGE[c] for c in clauses})],
                citations=cited,
            )

        def fallback(reason: str) -> AIResult:
            return render(template_clauses(passages, question_topics), "template", reason)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        notice = None if body.pasted_notice is None else redact(body.pasted_notice)[0]
        payload = {
            "question_topics": sorted(question_topics),
            "passages": [
                {"id": p.id, "summary": p.summary, "claims": list(p.approved_claim_ids)}
                for p in passages
            ],
            "untrusted_pasted_notice": notice,
        }

        def accept(data: dict[str, Any]) -> AIResult:
            problem = v.check_ask(data, retrieved)
            if problem is not None:
                return fallback(problem)
            if data["disposition"] == "abstain":
                return self._abstain(language, "model_abstained", mode="abstained")
            return render(data["clauses"], "model", None)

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

    def _abstain(self, language: Lang, reason: str, mode: Mode = "abstained") -> AIResult:
        line = render_clause("ask", "insufficient", language, {}, ())
        return _result(
            Task.ASK,
            mode,
            reason,
            [line],
            candidates=("insufficient",),
        )

    # ---------------------------------------------------------- (d) notice

    async def notice(self, body: NoticeBody, partition: str) -> AIResult:
        """Draft a public RWA notice from approved public facts only."""
        gate = assess_safety(body.safety, "", body.ventilation)
        if gate.state != "clear":
            return blocked_result(Task.NOTICE, gate)
        facts = public_facts(body.as_of, body.locality)
        language = body.language
        slots = {s.id: s for s in facts.slots}

        def render(
            clauses: Sequence[str],
            headline: str,
            message: str | None,
            mode: Mode,
            reason: str | None,
        ) -> AIResult:
            head = copy_bank()["headlines"][headline]
            text, lang = _lang_text(head, language)
            lines = [Rendered(text=text, lang=lang, slot_ids=(), source_ids=())]
            if message is not None:
                lines.append(render_message(message, language, slots))
            for clause in clauses:
                bank_id = facts.bank_ids.get(clause, clause)
                lines.append(
                    render_clause("notice", bank_id, language, slots, facts.sources.get(clause, ()))
                )
            cited = sorted({s for c in clauses for s in facts.sources.get(c, ())})
            return _result(
                Task.NOTICE,
                mode,
                reason,
                lines,
                candidates=[headline, *clauses],
                citations=cited,
                slots=facts.slots,
            )

        def fallback(reason: str) -> AIResult:
            return render(facts.template_clauses, facts.template_headline, None, "template", reason)

        blocked = self._remote_allowed(body.consent)
        if blocked is not None:
            return fallback(blocked)
        payload = {
            "mode": "archive" if facts.replay else "latest",
            "facts": [{"alias": f, "clause": c} for c, f in facts.available.items()],
            "language": language,
            "placeholders": sorted(facts.placeholders),
        }

        def accept(data: dict[str, Any]) -> AIResult:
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
        return await self._call(Task.NOTICE, payload, key, "public", accept, fallback)


# ---------------------------------------------------------------- explain helpers


@dataclass(frozen=True, slots=True)
class ExplainInfo:
    """What the model may choose for one plan."""

    available: frozenset[str]
    required: frozenset[str]
    citation_map: Mapping[str, tuple[str, ...]]
    phrase_placeholders: Mapping[str, tuple[str, ...]]
    placeholders: frozenset[str]
    states: Mapping[str, str]


def _state(plan: Plan, metric: str) -> str:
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
        m: _state(plan, m)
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


# ---------------------------------------------------------------- notice helpers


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
