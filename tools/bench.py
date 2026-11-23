"""Latency benchmark: p50/p95 per cohort through the full ASGI stack, in process.

Cohorts: replay, archive plan (fresh), explain template, explain model (fresh and cached) and
Latest-mode plan. Upstreams are a mock transport, so every cohort that would touch the network
is labelled "mocked"; nothing here measures a real provider or data API.
"""

from __future__ import annotations

import asyncio
import json
import statistics
import sys
import time
from collections.abc import Awaitable, Callable
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import load_settings, registry  # noqa: E402
from app.main import asgi  # noqa: E402
from app.planner import demo_request  # noqa: E402

SAFE = {
    "burning_now": "none",
    "suspected_co": False,
    "severe_breathlessness": False,
    "chest_pain": "none",
    "blue_lips": False,
    "child_distress": False,
    "child_fast_at_rest": False,
    "new_breathlessness": False,
}


def upstream(request: httpx.Request) -> httpx.Response:
    """Mock network: recorded Open-Meteo body; a fixed simulated Anthropic envelope."""
    if request.url.host == "air-quality-api.open-meteo.com":
        recorded = json.loads((ROOT / "tests/fixtures/forecast.json").read_text("utf-8"))
        return httpx.Response(200, json=recorded["body"])
    candidate = {
        "focus": "time",
        "phrases": ["keep_fixed", "compare_contact", "same_walk", "limitation"],
        "style": "short",
        "citations": ["inputs", "obs_av"],
        "message": "Do the errand at {best_window}: {errand_delta} less.",
    }
    return httpx.Response(
        200,
        json={
            "type": "message",
            "stop_reason": "end_turn",
            "content": [{"type": "text", "text": json.dumps(candidate)}],
        },
    )


def percentile(samples: list[float], q: float) -> float:
    """Nearest-rank percentile in milliseconds."""
    ordered = sorted(samples)
    rank = max(0, min(len(ordered) - 1, round(q * (len(ordered) - 1))))
    return ordered[rank]


async def measure(
    n: int, call: Callable[[int], Awaitable[httpx.Response]], before: Callable[[], None]
) -> list[float]:
    """Run `call` n times and return elapsed milliseconds; any non-2xx aborts the run.

    `before` runs outside the timed section (it resets per-client rate-limit buckets, which
    would otherwise reject a benchmark that sends more than the per-minute allowance).
    """
    samples = []
    for index in range(n):
        before()
        started = time.perf_counter()
        response = await call(index)
        samples.append((time.perf_counter() - started) * 1000)
        if response.status_code >= 300:
            raise RuntimeError(f"cohort request failed with {response.status_code}")
    return samples


async def main() -> int:
    """Run every cohort and print a table plus JSON."""
    n = registry().int("bench_n")
    env = {"APP_ENV": "test", "ANTHROPIC_API_KEY": "bench", "ENABLE_PAID_AI": "true"}
    controls = asgi(load_settings(env), transport=httpx.MockTransport(upstream))
    inner = controls.app
    base = json.loads(demo_request().model_dump_json())
    yes = {"adult_managed": True, "allow_remote": True}
    no = {"adult_managed": False, "allow_remote": False}
    results = []
    async with (
        inner.router.lifespan_context(inner),  # type: ignore[attr-defined]
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=controls), base_url="http://bench"
        ) as client,
    ):
        inner.state.revisions.clear()  # type: ignore[attr-defined]

        def body(revision: int, mode: str = "archive") -> dict[str, object]:
            payload = json.loads(json.dumps(base))
            payload["profile"]["revision"] = revision
            payload["context"]["mode"] = mode
            return payload

        async def fresh_explain(i: int) -> httpx.Response:
            return await client.post(
                "/v1/ai/explain",
                json={"plan_request": body(1000 + i), "focus": "time", "consent": yes},
            )

        async def cached_explain(_i: int) -> httpx.Response:
            return await client.post(
                "/v1/ai/explain",
                json={"plan_request": body(5000), "focus": "time", "consent": yes},
            )

        cohorts: list[tuple[str, str, Callable[[int], Awaitable[httpx.Response]]]] = [
            ("replay GET /v1/replay", "real (in-process)", lambda i: client.get("/v1/replay")),
            (
                "archive plan, fresh",
                "real (in-process)",
                lambda i: client.post("/v1/plan", json=body(i)),
            ),
            (
                "explain, template",
                "real (in-process)",
                lambda i: client.post(
                    "/v1/ai/explain",
                    json={"plan_request": body(2000 + i), "focus": "time", "consent": no},
                ),
            ),
            ("explain, model fresh", "mocked provider", fresh_explain),
            ("explain, model cached", "mocked provider", cached_explain),
            (
                "latest plan",
                "mocked upstreams",
                lambda i: client.post("/v1/plan", json=body(9000 + i, "latest")),
            ),
        ]
        for name, label, call in cohorts:
            inner.state.revisions.clear()  # type: ignore[attr-defined]
            samples = await measure(n, call, controls.limiter.buckets.clear)
            results.append(
                {
                    "cohort": name,
                    "label": label,
                    "n": n,
                    "p50_ms": round(statistics.median(samples), 2),
                    "p95_ms": round(percentile(samples, 0.95), 2),
                }
            )
    for row in results:
        print(
            f"{row['cohort']:<26} {row['label']:<20} n={row['n']:<3} "
            f"p50={row['p50_ms']:>8.2f} ms  p95={row['p95_ms']:>8.2f} ms"
        )
    (ROOT / "bench-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
