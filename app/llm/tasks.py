"""The four bounded GenAI tasks with consent, safety-first gating, caching and template fallback.

Each task runs the safety gate, deterministic preparation, consent check and cache lookup.
On a cache miss it reserves the daily budget, tries the provider once, validates and renders.
Code owns every number. The model only picks IDs and writes a placeholder-only `message`.

This module composes AIService and runs the profile task; Ask, Explain and the RWA notice
live in ask.py, explain.py and notice.py, and the shared pieces in core.py.
"""

from __future__ import annotations

from typing import Any

from app.llm import validate as v
from app.llm.ask import AskTask
from app.llm.core import (
    HTTP_REASONS,
    PROMPT_VERSION,
    TIMEOUT_REASONS,
    AIBody,
    AskBody,
    Budget,
    ExplainBody,
    Focus,
    NoticeBody,
    NoticeFact,
    ProfileBody,
    ProviderOutcome,
    ProviderOutcomeKind,
    classify_outcome,
    narrowed_schema,
)
from app.llm.explain import ALIASES, HEADLINE_PHRASES, ExplainTask
from app.llm.notice import NoticeTask
from app.llm.port import Task
from app.llm.redact import allowlist_words, redact
from app.llm.render import ai_result, blocked_result
from app.models import AIResult
from app.safety.gate import assess_safety

__all__ = [
    "ALIASES",
    "HEADLINE_PHRASES",
    "HTTP_REASONS",
    "PROMPT_VERSION",
    "TIMEOUT_REASONS",
    "AIBody",
    "AIService",
    "AskBody",
    "Budget",
    "ExplainBody",
    "Focus",
    "NoticeBody",
    "NoticeFact",
    "ProfileBody",
    "ProviderOutcome",
    "ProviderOutcomeKind",
    "classify_outcome",
    "narrowed_schema",
]


class AIService(AskTask, ExplainTask, NoticeTask):
    """Runs the four tasks. `dispatches` counts real provider calls (for efficiency tests)."""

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
