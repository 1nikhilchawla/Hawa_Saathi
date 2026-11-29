"""HMAC-keyed TTL + LRU cache for AI results, with single-flight and reset generations (§8.7)."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import time
from collections import OrderedDict
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from app.config import registry
from app.models import (
    AIResult,
)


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
            # Wake callers sharing the computation even when its owner is cancelled.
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
