"""Opt-in live smoke test. Never run in CI.

Without flags it checks the two data upstreams:
  * OpenAQ (CPCB via OpenAQ) - needs OPENAQ_API_KEY, otherwise reported "not run (missing key)";
  * Open-Meteo CAMS forecast - keyless.
With `--paid` (and ENABLE_PAID_AI=true plus a provider key) it also lists the provider's models
and runs the A08 canary: all four AI tasks once on synthetic inputs. Prints one JSON report with
the actual outcome of every check; it never invents a result.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from datetime import UTC, date, datetime
from decimal import Decimal
from pathlib import Path
from typing import Any

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.adapters.cpcb import fetch_cpcb_hours, station_for
from app.adapters.forecast import fetch_forecast
from app.config import load_settings
from app.llm.cache import AICache
from app.llm.port import make_provider
from app.llm.tasks import AIService, AskBody, ExplainBody, NoticeBody, ProfileBody
from app.models import Consent, SafetyFlags
from app.planner import demo_request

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


async def data_checks(client: httpx.AsyncClient, key: str | None) -> dict[str, Any]:
    """Run the OpenAQ and Open-Meteo checks."""
    now = datetime.now(UTC)
    report: dict[str, Any] = {"checked_at": now.isoformat(timespec="seconds")}
    if key:
        obs = await fetch_cpcb_hours("anand_vihar", now, client=client, api_key=key)
        status = "tested OK" if obs.state == "ok" else f"failed ({obs.reason})"
        latest = None if obs.latest is None else obs.latest.end.isoformat()
        report["openaq"] = {"status": status, "latest_end": latest}
    else:
        report["openaq"] = {"status": "not run (missing OPENAQ_API_KEY)"}
    station = station_for("anand_vihar")
    if station is None:
        report["open_meteo"] = {"status": "not run (no station mapping)"}
        return report
    forecast = await fetch_forecast(
        Decimal(station["lat"]), Decimal(station["lon"]), now, client=client
    )
    report["open_meteo"] = {
        "status": "tested OK" if forecast.state == "ok" else f"failed ({forecast.reason})",
        "hours": len(forecast.hours),
    }
    return report


async def paid_checks(client: httpx.AsyncClient) -> dict[str, Any]:
    """List models and run the four-task canary once with explicit consent."""
    settings = load_settings()
    provider = make_provider(settings, client)
    if provider.name == "disabled":
        return {"provider": "not run (ENABLE_PAID_AI is false or no key)"}
    report: dict[str, Any] = {"provider": settings.llm_provider, "model": settings.model_id}
    if settings.llm_provider == "anthropic" and settings.anthropic_api_key:
        listing = await client.get(
            "https://api.anthropic.com/v1/models",
            headers={"x-api-key": settings.anthropic_api_key, "anthropic-version": "2023-06-01"},
        )
        ids = [m.get("id") for m in listing.json().get("data", [])] if listing.is_success else []
        report["model_listed"] = settings.model_id in ids
    service = AIService(provider, AICache(secret=settings.session_hmac_key))
    yes = Consent(adult_managed=True, allow_remote=True)
    results = [
        await service.profile(
            ProfileBody(
                text="School ki chhutti fixed hai, samaan baad mein",
                language="en",
                consent=yes,
                safety=SAFE,
                ventilation="open",
                revision=0,
            ),
            "canary",
        ),
        await service.explain(
            ExplainBody(plan_request=demo_request(), focus="time", consent=yes), "canary"
        ),
        await service.ask(
            AskBody(
                question="Paudhe se dhuaan saaf?",
                language="en",
                locality="anand_vihar",
                as_of=date(2026, 11, 12),
                consent=yes,
                safety=SAFE,
                ventilation="open",
            ),
            "canary",
        ),
        await service.notice(
            NoticeBody(
                as_of=date(2026, 11, 12),
                locality="anand_vihar",
                language="en",
                consent=yes,
                safety=SAFE,
                ventilation="open",
            ),
            "canary",
        ),
    ]
    report["a08"] = [{"task": r.task, "mode": r.mode, "reason": r.reason} for r in results]
    return report


async def run(paid: bool) -> dict[str, Any]:
    """Run the requested checks with one shared client."""
    settings = load_settings()
    async with httpx.AsyncClient() as client:
        report = await data_checks(client, settings.openaq_api_key)
        report["ai"] = (
            await paid_checks(client) if paid else {"provider": "not run (--paid not given)"}
        )
    return report


def main() -> int:
    """Parse flags, run checks and print a JSON report."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--paid", action="store_true", help="also run the paid A08 canary")
    args = parser.parse_args()
    print(json.dumps(asyncio.run(run(args.paid)), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
