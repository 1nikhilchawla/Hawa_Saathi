"""One live provider call per AI task through the app's own code path (round 4, ALIGN-04 G-1).

Paid, so it is opt-in: it runs only with `--yes-paid-calls` and a provider key in `.env` (checked
by length, never printed). It builds the real `AIService` with `make_provider` and the repo's caps
(per-task output caps, `llm_deadline`, `daily_llm_calls`), sends one request per row (profile,
explain in English and Hindi, ask, notice in English and Hindi) with a fresh cache, and stops
after `MAX_CALLS`. It prints a markdown table for `docs/AI_LIVE_CHECK.md` (HTTP status, model,
mode, reason, latency, tokens and the validator outcome per row); the history there is kept.
No key, header or personal text is written anywhere; the inputs are fixed example sentences.

Usage: make ai-live-check ARGS=--yes-paid-calls
   or: uv run python tools/ai_live_check.py --yes-paid-calls [--tasks ask,notice]
The dedicated make target is opt-in and excluded from make check and CI.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, date, datetime
from functools import partial
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import load_settings, registry  # noqa: E402  # Add the repo to sys.path first.
from app.llm.cache import AICache  # noqa: E402  # Add the repo to sys.path first.
from app.llm.port import make_provider  # noqa: E402  # Add the repo to sys.path first.
from app.llm.tasks import AIService, AskBody, ExplainBody, NoticeBody, ProfileBody  # noqa: E402  # Add the repo to sys.path first.
from app.models import Consent, SafetyFlags  # noqa: E402  # Add the repo to sys.path first.
from app.planner import demo_request  # noqa: E402  # Add the repo to sys.path first.

MAX_CALLS = 6
YES = Consent(adult_managed=True, allow_remote=True)
SAFE = SafetyFlags(
    burning_now="none",
    suspected_co=False,
    severe_breathlessness=False,
    chest_pain="none",
    blue_lips=False,
    child_distress=False,
    child_fast_at_rest=False,
    new_breathlessness=False,
)
RECORDED_DAY = date(2026, 11, 12)
# Fixed example sentences: no names, numbers that identify anyone, or health details.
PROFILE_TEXT = (
    "School pickup 3:30 baje fixed hai. Sabzi lene subah jaana hai, woh shift ho sakta hai. "
    "Ghar mein LPG hai, ek kamra."
)
ASK_TEXT = "Do houseplants clean smoke from a room?"


@dataclass
class Exchange:
    """What the provider returned for one request (status, model, token usage)."""

    status: int
    model: str
    input_tokens: int | None
    output_tokens: int | None


def read_env(path: Path) -> dict[str, str]:
    """Parse KEY=VALUE lines from `.env` without exporting them to the process."""
    if not path.exists():
        return {}
    pairs = (line.split("=", 1) for line in path.read_text("utf-8").splitlines() if "=" in line)
    return {k.strip(): v.strip() for k, v in pairs if k.strip() and not k.strip().startswith("#")}


def usage(body: dict[str, Any]) -> tuple[int | None, int | None]:
    """Input and output token counts from an Anthropic or xAI response body."""
    raw = body.get("usage")
    if not isinstance(raw, Mapping):
        return None, None
    inp = raw.get("input_tokens", raw.get("prompt_tokens"))
    out = raw.get("output_tokens", raw.get("completion_tokens"))
    return (inp if isinstance(inp, int) else None, out if isinstance(out, int) else None)


async def run(wanted: set[str]) -> list[dict[str, object]]:
    """Make one call per task and return one row per task, then a summary row."""
    env = {**read_env(ROOT / ".env"), "ENABLE_PAID_AI": "true"}
    settings = load_settings(env)
    if len(settings.provider_key() or "") == 0:
        raise SystemExit("No provider key in .env: everything stays in template mode.")
    exchanges: list[Exchange] = []
    rows: list[dict[str, object]] = []
    async with httpx.AsyncClient(event_hooks={"response": [_recorder(exchanges)]}) as client:
        service = AIService(make_provider(settings, client), AICache(secret=os.urandom(32)))
        for name, call in _calls(service):
            if name.split()[0] not in wanted:
                continue
            before = len(exchanges)
            started = time.perf_counter()
            result = await call()
            elapsed = (time.perf_counter() - started) * 1000
            if service.dispatches > MAX_CALLS:
                raise SystemExit("Call cap exceeded; stopping.")
            sent = exchanges[before:]
            rows.append(_row(name, result, elapsed, sent[0] if sent else None, settings.model_id))
    rows.append(
        {
            "calls": service.dispatches,
            "version": settings.anthropic_version,
            "requested_model": settings.model_id,
            "provider": settings.llm_provider,
        }
    )
    return rows


def _recorder(exchanges: list[Exchange]) -> Callable[[httpx.Response], Awaitable[None]]:
    """A response hook that appends each provider response's status, model and usage."""

    async def record(response: httpx.Response) -> None:
        """Keep the status, served model and token usage of each provider response."""
        await response.aread()
        try:
            body = response.json()
        except ValueError:
            body = {}
        body = body if isinstance(body, dict) else {}
        inp, out = usage(body)
        exchanges.append(Exchange(response.status_code, str(body.get("model", "")), inp, out))

    return record


def _calls(service: AIService) -> list[tuple[str, Callable[[], Awaitable[Any]]]]:
    """Each row's task name and its one AIService call, in report order (nothing sent yet)."""
    plan_hi = demo_request()
    plan_hi = plan_hi.model_copy(
        update={"context": plan_hi.context.model_copy(update={"language": "hi"})}
    )
    place: dict[str, Any] = {
        "as_of": RECORDED_DAY,
        "locality": "anand_vihar",
        "consent": YES,
        "safety": SAFE,
        "ventilation": "open",
    }
    profile = ProfileBody(
        text=PROFILE_TEXT, language="en", consent=YES, safety=SAFE, ventilation="open", revision=0
    )
    return [
        ("profile (Hinglish interpret)", partial(service.profile, profile, "live-check-profile")),
        (
            "explain (English)",
            partial(
                service.explain,
                ExplainBody(plan_request=demo_request(), focus="time", consent=YES),
                "live-check-explain",
            ),
        ),
        (
            "explain (Hindi)",
            partial(
                service.explain,
                ExplainBody(plan_request=plan_hi, focus="time", consent=YES),
                "live-check-explain-hi",
            ),
        ),
        (
            "ask",
            partial(
                service.ask, AskBody(question=ASK_TEXT, language="en", **place), "live-check-ask"
            ),
        ),
        (
            "notice (English)",
            partial(service.notice, NoticeBody(language="en", **place), "live-check-notice"),
        ),
        (
            "notice (Hindi)",
            partial(service.notice, NoticeBody(language="hi", **place), "live-check-notice-hi"),
        ),
    ]


def _row(
    name: str, result: Any, elapsed: float, ex: Exchange | None, model_id: str
) -> dict[str, object]:
    """One report row: what the provider returned and whether the validators passed it."""
    return {
        "task": name,
        "http": ex.status if ex else "no call",
        "model": (ex.model or model_id) if ex else "none",
        "mode": result.mode,
        "reason": result.reason or "",
        "latency_ms": round(elapsed),
        "tokens_in": ex.input_tokens if ex else None,
        "tokens_out": ex.output_tokens if ex else None,
        "validator": "passed" if result.mode == "model" else f"fell back ({result.reason})",
    }


def write(rows: list[dict[str, object]]) -> None:
    """Print one run's markdown table for docs/AI_LIVE_CHECK.md (the history there is kept)."""
    meta = rows[-1]
    caps = ", ".join(
        f"{task} {registry().int(f'max_output_tokens_{task}')}"
        for task in ("profile", "explain", "ask", "notice")
    )
    caps = (
        f"output tokens {caps}; `llm_deadline` {registry().seconds('llm_deadline')} s, "
        f"`daily_llm_calls` {registry().int('daily_llm_calls')}"
    )
    stamp = f"{datetime.now(UTC):%d %b %Y %H:%M} UTC"
    lines = [
        f"Run on {stamp} with `uv run python tools/ai_live_check.py --yes-paid-calls`: one real",
        f"call per row through `AIService` → `make_provider` → the {meta['provider']} API,",
        f"version `{meta['version']}`, model `{meta['requested_model']}`, the repo's caps",
        f"({caps}) and a fresh cache. Provider calls made: **{meta['calls']}**.",
        "",
        "| Task | HTTP | Model (served) | Mode | Reason | Latency ms | Tokens in / out "
        "| Validator |",
        "|---|---|---|---|---|---:|---|---|",
    ]
    for r in rows[:-1]:
        tokens = f"{r['tokens_in']} / {r['tokens_out']}" if r["tokens_in"] is not None else "—"
        lines.append(
            f"| {r['task']} | {r['http']} | `{r['model']}` | {r['mode']} | {r['reason'] or '—'} | "
            f"{r['latency_ms']} | {tokens} | {r['validator']} |"
        )
    print("\n".join(lines))
    print(json.dumps(rows, indent=1))


def main() -> None:
    """Parse the opt-in flag, run the check and write the report."""
    parser = argparse.ArgumentParser(description="One live call per AI task (paid, opt-in).")
    parser.add_argument(
        "--yes-paid-calls", action="store_true", help=f"confirm up to {MAX_CALLS} paid calls"
    )
    parser.add_argument(
        "--tasks", default="profile,explain,ask,notice", help="comma-separated subset"
    )
    args = parser.parse_args()
    if not args.yes_paid_calls:
        raise SystemExit("Refusing to make paid calls without --yes-paid-calls.")
    write(asyncio.run(run(set(args.tasks.split(",")))))


if __name__ == "__main__":
    main()
