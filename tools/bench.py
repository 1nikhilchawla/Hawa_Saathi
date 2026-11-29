"""Latency benchmark: p50/p95 per cohort through the full ASGI stack, in process.

Cohorts: replay, archive plan (fresh), explain template, explain model (fresh and cached) and
Latest-mode plan. Upstreams are a mock transport, so every cohort that would touch the network
is labelled "mocked"; nothing here measures a real provider or data API.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import math
import platform
import re
import statistics
import sys
import time
from collections.abc import Awaitable, Callable
from datetime import date
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.config import load_settings, registry  # noqa: E402  # Add the repo to sys.path first.
from app.main import asgi  # noqa: E402  # Add the repo to sys.path first.
from app.planner import demo_request  # noqa: E402  # Add the repo to sys.path first.

VERIFICATION = ROOT / "docs" / "VERIFICATION.md"
START = "<!-- bench:start (written by `make bench-doc`; do not edit by hand) -->"
END = "<!-- bench:end -->"
# Cohort name and how real it is, in the order the table lists them.
COHORTS: tuple[tuple[str, str], ...] = (
    ("replay GET /v1/replay", "real (in-process)"),
    ("archive plan, fresh", "real (in-process)"),
    ("explain, template", "real (in-process)"),
    ("explain, model fresh", "mocked provider"),
    ("explain, model cached", "mocked provider"),
    ("latest plan", "mocked upstreams"),
)
ROW = re.compile(r"^\| (.+?) \| (.+?) \| ([\d.]+) \| ([\d.]+) \|$", re.MULTILINE)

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
    """Nearest-rank percentile in milliseconds, using the one-based ceil(q * n)."""
    ordered = sorted(samples)
    rank = max(1, min(len(ordered), math.ceil(q * len(ordered))))
    return ordered[rank - 1]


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


def markdown_block(rows: list[dict[str, object]], stamp: str) -> str:
    """The verification timing paragraph and table for one run, ending with a newline."""
    lines = [
        f"Measured {stamp} with `python tools/bench.py`: in-process ASGI,",
        f"n = {rows[0]['n']} per cohort. Cohorts that would reach the network are mocked.",
        "",
        "| Cohort | Label | p50 ms | p95 ms |",
        "|---|---|---:|---:|",
    ]
    for r in rows:
        p50, p95 = float(str(r["p50_ms"])), float(str(r["p95_ms"]))
        lines.append(f"| {r['cohort']} | {r['label']} | {p50:.2f} | {p95:.2f} |")
    return "\n".join(lines) + "\n"


def parse_block(text: str) -> tuple[list[dict[str, object]], str]:
    """Read a block written by `markdown_block` back into its rows and stamp."""
    stamp = re.search(r"^Measured (.+?) with `python tools/bench\.py`", text, re.MULTILINE)
    n = re.search(r"^n = (\d+) per cohort", text, re.MULTILINE)
    if stamp is None or n is None:
        raise ValueError("benchmark block has no stamp line")
    rows: list[dict[str, object]] = [
        {
            "cohort": c,
            "label": lab,
            "n": int(n.group(1)),
            "p50_ms": float(p50),
            "p95_ms": float(p95),
        }
        for c, lab, p50, p95 in ROW.findall(text)
        if c != "Cohort"
    ]
    return rows, stamp.group(1)


def write_timing_table(
    rows: list[dict[str, object]], stamp: str, path: Path = VERIFICATION
) -> None:
    """Replace the text between the bench markers in `path`; the rest stays byte for byte."""
    text = path.read_text(encoding="utf-8")
    if text.count(START) != 1 or text.count(END) != 1:
        raise ValueError(f"{path.name} needs exactly one {START!r} and one {END!r}")
    head, rest = text.split(START + "\n", 1)
    tail = rest.split(END, 1)[1]
    out = head + START + "\n" + markdown_block(rows, stamp) + END + tail
    path.write_text(out, encoding="utf-8", newline="\n")


def run_stamp() -> str:
    """Date, operating system and Python version for the verification record."""
    host = f"{platform.system()} {platform.release()}"
    return f"{date.today().isoformat()}, {host}, Python {platform.python_version()}"


async def main(write: bool = False) -> int:
    """Run every cohort and report results, optionally refreshing the verification page."""
    n = registry().int("bench_n")
    env = {"APP_ENV": "test", "ANTHROPIC_API_KEY": "bench", "ENABLE_PAID_AI": "true"}
    controls = asgi(load_settings(env), transport=httpx.MockTransport(upstream))
    inner = controls.app
    results: list[dict[str, object]] = []
    async with (
        inner.router.lifespan_context(inner),  # type: ignore[attr-defined]  # The ASGI app here is FastAPI.
        httpx.AsyncClient(
            transport=httpx.ASGITransport(app=controls), base_url="http://bench"
        ) as client,
    ):
        inner.state.revisions.clear()  # type: ignore[attr-defined]  # The ASGI app here is FastAPI.
        calls = _cohort_calls(client, json.loads(demo_request().model_dump_json()))
        for name, label in COHORTS:
            inner.state.revisions.clear()  # type: ignore[attr-defined]  # The ASGI app here is FastAPI.
            if name == "explain, model cached":
                controls.limiter.buckets.clear()
                (await calls[name](0)).raise_for_status()
            samples = await measure(n, calls[name], controls.limiter.buckets.clear)
            results.append(
                {
                    "cohort": name,
                    "label": label,
                    "n": n,
                    "p50_ms": round(statistics.median(samples), 2),
                    "p95_ms": round(percentile(samples, 0.95), 2),
                }
            )
    _report(results, write)
    return 0


Call = Callable[[int], Awaitable[httpx.Response]]


def _cohort_calls(client: httpx.AsyncClient, base: dict[str, Any]) -> dict[str, Call]:
    """One request per cohort; `i` varies the revision so a 'fresh' cohort never hits a cache."""
    yes = {"adult_managed": True, "allow_remote": True}
    no = {"adult_managed": False, "allow_remote": False}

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

    return {
        "replay GET /v1/replay": lambda i: client.get("/v1/replay"),
        "archive plan, fresh": lambda i: client.post("/v1/plan", json=body(i)),
        "explain, template": lambda i: client.post(
            "/v1/ai/explain",
            json={"plan_request": body(2000 + i), "focus": "time", "consent": no},
        ),
        "explain, model fresh": fresh_explain,
        "explain, model cached": cached_explain,
        "latest plan": lambda i: client.post("/v1/plan", json=body(9000 + i, "latest")),
    }


def _report(results: list[dict[str, object]], write: bool) -> None:
    """Print the table, save `bench-results.json` and optionally update the verification page."""
    for row in results:
        print(
            f"{row['cohort']:<26} {row['label']:<20} n={row['n']:<3} "
            f"p50={row['p50_ms']:>8.2f} ms  p95={row['p95_ms']:>8.2f} ms"
        )
    (ROOT / "bench-results.json").write_text(json.dumps(results, indent=2), encoding="utf-8")
    if write:
        write_timing_table(results, run_stamp())
        print(f"wrote the timing table to {VERIFICATION.relative_to(ROOT)}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--write-readme", action="store_true", help="rewrite the verification timing table"
    )
    raise SystemExit(asyncio.run(main(parser.parse_args().write_readme)))
