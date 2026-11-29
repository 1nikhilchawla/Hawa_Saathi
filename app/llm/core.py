"""Shared pieces of the four AI tasks: request bodies, provider outcome, daily budget, TaskCore.

TaskCore holds what every task runs through: the deterministic safety screen, the consent and
provider checks, the cache and the one provider attempt with its validation callback. The tasks
themselves live in tasks.py (profile), ask.py, explain.py and notice.py.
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

from app.config import load_json, registry
from app.llm import validate as v
from app.llm.cache import AICache
from app.llm.port import Provider, Task, system_prompt
from app.llm.render import Lang, copy_bank
from app.llm.trace import write_trace
from app.models import (
    AIResult,
    Consent,
    Id,
    PlanRequest,
    SafetyFlags,
    SafetyResult,
    Strict,
    Ventilation,
)
from app.retrieval.index import corpus
from app.safety.gate import assess_safety

PROMPT_VERSION = "prompt-2026-11-28.1"
Focus = Literal["time", "meal", "trip", "room", "free"]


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


# ---------------------------------------------------------------- service core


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


class TaskCore:
    """What every task shares. `dispatches` counts real provider calls (for efficiency tests)."""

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
