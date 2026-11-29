"""Data adapters plus the shared, bounded upstream GET used by the live adapters.

`fetch_json` enforces an exact host allowlist, a 3 s total / 1 s connect budget, at most one retry
after `retry_delay` plus jitter (honouring Retry-After when it fits), no redirects and a JSON MIME
type. The 1 MiB size check runs after HTTPX buffers the response. Upstream failures return a reason.
"""

from __future__ import annotations

import asyncio
import random
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import urlsplit

import httpx

from app.config import registry

ALLOWED_HOSTS = frozenset({"api.openaq.org", "air-quality-api.open-meteo.com"})


@dataclass(frozen=True, slots=True)
class Fetched:
    """Outcome of one bounded GET: parsed JSON or a failure reason."""

    body: Any | None
    reason: str | None
    attempts: int


def _retry_after(response: httpx.Response) -> float | None:
    """Seconds from a numeric Retry-After header, if present."""
    raw = response.headers.get("retry-after")
    if raw is None:
        return None
    try:
        return max(0.0, float(raw))
    except ValueError:
        return None


async def fetch_json(
    client: httpx.AsyncClient,
    url: str,
    params: Mapping[str, str] | None = None,
    headers: Mapping[str, str] | None = None,
    *,
    sleep: Callable[[float], Any] = asyncio.sleep,
    clock: Callable[[], float] = time.monotonic,
) -> Fetched:
    """GET JSON from an allowlisted host within the upstream budget."""
    if urlsplit(url).hostname not in ALLOWED_HOSTS or urlsplit(url).scheme != "https":
        return Fetched(None, "host_not_allowed", 0)
    reg = registry()
    total = reg.seconds("upstream_deadline")
    connect = reg.seconds("connect_timeout")
    started = clock()
    attempts = 0
    last = "upstream_error"
    while attempts <= reg.int("max_get_retries"):
        attempts += 1
        remaining = total - (clock() - started)
        if remaining <= 0:
            return Fetched(None, "timeout", attempts - 1)
        limit = min(total, remaining)
        timeout = httpx.Timeout(limit, connect=min(connect, limit))
        try:
            async with asyncio.timeout(limit):
                response = await client.get(
                    url, params=params, headers=headers, timeout=timeout, follow_redirects=False
                )
        except (TimeoutError, httpx.TimeoutException):
            last = "timeout"
            response = None
        except httpx.HTTPError:
            last = "outage"
            response = None
        if response is not None:
            if response.status_code == 200:
                return _decode(response, attempts)
            last = "rate_limited" if response.status_code == 429 else "outage"
            if response.status_code in (401, 403):
                return Fetched(None, "auth_error", attempts)
        # Not a secret: retry jitter only spreads retries out, so a pseudo-random draw is enough.
        jitter = random.uniform(0, reg.seconds("retry_delay"))  # noqa: S311  # Jitter. # nosec B311
        delay = reg.seconds("retry_delay") + jitter
        hinted = _retry_after(response) if response is not None else None
        if hinted is not None:
            delay = max(delay, hinted)
        if attempts > reg.int("max_get_retries") or delay >= total - (clock() - started):
            break
        await sleep(delay)
    return Fetched(None, last, attempts)


def _decode(response: httpx.Response, attempts: int) -> Fetched:
    """Check MIME type and size, then parse JSON."""
    if not response.headers.get("content-type", "").startswith("application/json"):
        return Fetched(None, "not_json", attempts)
    if len(response.content) > registry().int("upstream_max_bytes"):
        return Fetched(None, "too_large", attempts)
    try:
        return Fetched(response.json(), None, attempts)
    except ValueError:
        return Fetched(None, "not_json", attempts)


@dataclass(slots=True)
class TTLCache:
    """Tiny time-based cache for live responses; entries keep their original fetch time."""

    ttl_seconds: float
    clock: Callable[[], float] = time.monotonic
    entries: dict[str, tuple[float, Any]] = field(default_factory=dict)

    def get(self, key: str) -> Any | None:
        """Return a fresh value or None."""
        hit = self.entries.get(key)
        if hit is None or self.clock() - hit[0] > self.ttl_seconds:
            return None
        return hit[1]

    def put(self, key: str, value: Any) -> None:
        """Store a value stamped with the current time."""
        self.entries[key] = (self.clock(), value)
