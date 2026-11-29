"""Typed read-only views of the constants registry and environment settings.

`config/constants.json` is the only authored place for numbers. This module loads it once,
validates each entry and exposes typed accessors. Environment settings are read here too, and a
public deployment fails fast on insecure defaults.
"""

from __future__ import annotations

import json
import os
from collections.abc import Mapping
from dataclasses import dataclass
from datetime import time
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path
from types import MappingProxyType
from typing import Literal, cast

from pydantic import TypeAdapter

from app.models import Source

ROOT = Path(__file__).resolve().parents[1]
CONSTANTS_PATH = ROOT / "config" / "constants.json"
DATA_DIR = ROOT / "data"
CONTRACTS_DIR = ROOT / "contracts"
WEB_DIST = ROOT / "web" / "dist"

Band = tuple[Decimal, Decimal, str]
EXAMPLE_SESSION_KEY = "change-me-to-a-long-random-string"


def _dec(text: object, where: str) -> Decimal:
    """Parse a decimal string; reject floats, NaN and infinity.

    Raises:
        ValueError: if the value is not a finite decimal string.

    """
    if not isinstance(text, str):
        raise ValueError(f"{where}: numbers must be decimal strings")
    try:
        value = Decimal(text)
    except InvalidOperation as exc:
        raise ValueError(f"{where}: not a decimal") from exc
    if not value.is_finite():
        raise ValueError(f"{where}: not finite")
    return value


@dataclass(frozen=True, slots=True)
class Constant:
    """One registry entry: value, unit, range, range kind and provenance."""

    name: str
    value: Decimal | tuple[Band, ...]
    unit: str
    range: tuple[Decimal, Decimal] | None
    range_kind: str
    source_id: str
    year: int
    applies_to: str
    locator: str | None


class Registry:
    """Read-only, typed lookup over `config/constants.json`."""

    def __init__(self, version: str, entries: Mapping[str, Constant]) -> None:
        """Store a validated, immutable mapping of entries."""
        self.version = version
        self._entries = MappingProxyType(dict(entries))

    def names(self) -> tuple[str, ...]:
        """Return all registered constant names."""
        return tuple(self._entries)

    def entry(self, name: str) -> Constant:
        """Return the full entry for `name`.

        Raises:
            KeyError: if the constant is not registered.

        """
        return self._entries[name]

    def dec(self, name: str) -> Decimal:
        """Return a scalar constant as an exact Decimal.

        Raises:
            TypeError: if the constant is a table, not a scalar.

        """
        value = self._entries[name].value
        if not isinstance(value, Decimal):
            raise TypeError(f"{name} is not a scalar constant")
        return value

    def int(self, name: str) -> int:
        """Return an integral scalar constant as int.

        Raises:
            ValueError: if the value has a fractional part.

        """
        value = self.dec(name)
        if value != value.to_integral_value():
            raise ValueError(f"{name} is not integral")
        return int(value)

    def seconds(self, name: str) -> float:
        """Return a duration constant as float seconds, for I/O timeouts only."""
        return float(self.dec(name))

    def bands(self, name: str) -> tuple[Band, ...]:
        """Return a banded table constant such as `naqi_bands`.

        Raises:
            TypeError: if the constant is a scalar.

        """
        value = self._entries[name].value
        if isinstance(value, Decimal):
            raise TypeError(f"{name} is a scalar")
        return value


def _parse_entry(raw: Mapping[str, object]) -> Constant:
    """Validate one raw JSON entry and convert it to a Constant.

    Raises:
        ValueError: on a missing field, unknown key, bad range or bad value.

    """
    expected = {
        "name",
        "value",
        "unit",
        "range",
        "range_kind",
        "source_id",
        "year",
        "applies_to",
        "locator",
    }
    if set(raw) != expected:
        raise ValueError(f"constant keys must be exactly {sorted(expected)}")
    name = str(raw["name"])
    value = _parse_value(raw["value"], name)
    rng = _parse_range(raw["range"], raw["range_kind"], name)
    year = raw["year"]
    if not isinstance(year, int) or isinstance(year, bool):
        raise ValueError(f"{name}: year must be an integer")
    locator = raw["locator"]
    return Constant(
        name=name,
        value=value,
        unit=str(raw["unit"]),
        range=rng,
        range_kind=str(raw["range_kind"]),
        source_id=str(raw["source_id"]),
        year=year,
        applies_to=str(raw["applies_to"]),
        locator=None if locator is None else str(locator),
    )


def _parse_value(value_raw: object, name: str) -> Decimal | tuple[Band, ...]:
    """A decimal, or a list of [lo, hi, label] bands in non-reversed order.

    Raises:
        ValueError: on a malformed band, a reversed band or a bad number.

    """
    if not isinstance(value_raw, list):
        return _dec(value_raw, name)
    bands: list[Band] = []
    for band in value_raw:
        if not isinstance(band, list) or len(band) != 3:
            raise ValueError(f"{name}: band must be [lo, hi, label]")
        lo, hi = _dec(band[0], name), _dec(band[1], name)
        if lo > hi:
            raise ValueError(f"{name}: reversed band")
        bands.append((lo, hi, str(band[2])))
    return tuple(bands)


def _parse_range(
    range_raw: object, range_kind: object, name: str
) -> tuple[Decimal, Decimal] | None:
    """A [lo, hi] sensitivity range, or None when the source supplies none.

    Raises:
        ValueError: on a null range with another kind, a malformed range or a reversed range.

    """
    if range_raw is None:
        if range_kind != "not supplied":
            raise ValueError(f"{name}: a null range requires range_kind 'not supplied'")
        return None
    if not isinstance(range_raw, list) or len(range_raw) != 2:
        raise ValueError(f"{name}: range must be [lo, hi]")
    rng = (_dec(range_raw[0], name), _dec(range_raw[1], name))
    if rng[0] > rng[1]:
        raise ValueError(f"{name}: reversed range")
    return rng


def load_registry(path: Path = CONSTANTS_PATH) -> Registry:
    """Load and validate the constants registry from disk.

    Raises:
        ValueError: if any entry is invalid or a name repeats.

    """
    doc = json.loads(path.read_text(encoding="utf-8"))
    entries: dict[str, Constant] = {}
    for raw in doc["entries"]:
        entry = _parse_entry(raw)
        if entry.name in entries:
            raise ValueError(f"duplicate constant {entry.name}")
        entries[entry.name] = entry
    return Registry(str(doc["version"]), entries)


@lru_cache(maxsize=1)
def registry() -> Registry:
    """Return the process-wide registry, loaded once."""
    return load_registry()


def load_json(name: str) -> dict[str, object]:
    """Read one JSON document from `data/`."""
    return cast(dict[str, object], json.loads((DATA_DIR / name).read_text(encoding="utf-8")))


@lru_cache(maxsize=1)
def sources_by_id() -> Mapping[str, Source]:
    """Return validated source records keyed by ID."""
    raw = json.dumps(load_json("sources.json")["sources"])
    records = TypeAdapter(list[Source]).validate_json(raw)
    return MappingProxyType({s.id: s for s in records})


Provider = Literal["anthropic", "xai"]
AppEnv = Literal["development", "production", "test"]


# Messages API version (ANTHROPIC_VERSION). 2026-10-21 is the latest; it rejects temperature,
# top_p and top_k with a 400, which the providers never send. 2023-06-01 is still accepted.
DEFAULT_ANTHROPIC_VERSION = "2026-10-21"
# Ceiling for DAILY_LLM_CALLS, so a typo cannot authorise unbounded spend.
MAX_DAILY_LLM_CALLS = 100_000


@dataclass(frozen=True, slots=True)
class Settings:
    """Environment configuration. Secrets never leave the server."""

    app_env: AppEnv
    llm_provider: Provider
    model_id: str
    anthropic_api_key: str | None
    xai_api_key: str | None
    openaq_api_key: str | None
    enable_paid_ai: bool
    session_hmac_key: bytes
    allowed_origin: str | None
    https: bool
    trust_proxy: bool = False
    anthropic_version: str = DEFAULT_ANTHROPIC_VERSION
    daily_llm_calls: int | None = None
    replay_clock: time | None = None
    ai_trace_dir: Path | None = None

    def provider_key(self) -> str | None:
        """Return the API key for the selected provider, if configured."""
        return self.anthropic_api_key if self.llm_provider == "anthropic" else self.xai_api_key

    def paid_ai_ready(self) -> bool:
        """Report whether paid AI is explicitly enabled and a key exists."""
        return self.enable_paid_ai and bool(self.provider_key())


DEFAULT_MODELS: Mapping[Provider, str] = {"anthropic": "claude-haiku-5-5", "xai": "grok-4.3"}
MIN_SESSION_KEY = 32


def load_settings(env: Mapping[str, str] | None = None) -> Settings:
    """Build Settings from the environment.

    Raises:
        RuntimeError: in production when the session key is missing, the example value or short,
            or when the provider name is unknown.

    """
    source = os.environ if env is None else env
    app_env = source.get("APP_ENV", "development")
    if app_env not in ("development", "production", "test"):
        raise RuntimeError("APP_ENV must be development, production or test")
    provider = source.get("LLM_PROVIDER", "anthropic")
    if provider not in ("anthropic", "xai"):
        raise RuntimeError("LLM_PROVIDER must be anthropic or xai")
    provider_t = cast(Provider, provider)
    key = source.get("SESSION_HMAC_KEY", "")
    if app_env == "production" and (len(key) < MIN_SESSION_KEY or key == EXAMPLE_SESSION_KEY):
        raise RuntimeError("SESSION_HMAC_KEY must be a random secret of at least 32 characters")
    if not key:
        key = os.urandom(MIN_SESSION_KEY).hex()
    return Settings(
        app_env=cast(AppEnv, app_env),
        llm_provider=provider_t,
        model_id=source.get("MODEL_ID") or DEFAULT_MODELS[provider_t],
        anthropic_api_key=source.get("ANTHROPIC_API_KEY") or None,
        xai_api_key=source.get("XAI_API_KEY") or None,
        openaq_api_key=source.get("OPENAQ_API_KEY") or None,
        enable_paid_ai=source.get("ENABLE_PAID_AI", "false").lower() == "true",
        session_hmac_key=key.encode("utf-8"),
        allowed_origin=source.get("ALLOWED_ORIGIN") or None,
        https=source.get("PUBLIC_HTTPS", "false").lower() == "true",
        trust_proxy=source.get("TRUST_PROXY_HEADERS", "false").lower() == "true",
        anthropic_version=source.get("ANTHROPIC_VERSION") or DEFAULT_ANTHROPIC_VERSION,
        daily_llm_calls=_daily_cap(source.get("DAILY_LLM_CALLS")),
        replay_clock=_replay_clock(source.get("REPLAY_CLOCK")),
        ai_trace_dir=_ai_trace_dir(source.get("AI_TRACE_DIR"), app_env),
    )


def _ai_trace_dir(raw: str | None, app_env: str) -> Path | None:
    """Parse AI_TRACE_DIR: a development aid that records redacted AI calls for the demo video.

    Raises:
        RuntimeError: when set in production, where nothing about a visitor's call is kept.
    """
    if raw is None or raw.strip() == "":
        return None
    if app_env == "production":
        raise RuntimeError("AI_TRACE_DIR is a development aid and is refused in production")
    return Path(raw.strip())


def _daily_cap(raw: str | None) -> int | None:
    """Parse DAILY_LLM_CALLS (provider calls per day for the whole server); None keeps the default.

    Raises:
        RuntimeError: unless it is a whole number from 1 to MAX_DAILY_LLM_CALLS.
    """
    if raw is None or raw.strip() == "":
        return None
    if not raw.strip().isdigit() or not 1 <= int(raw) <= MAX_DAILY_LLM_CALLS:
        raise RuntimeError(
            f"DAILY_LLM_CALLS must be a whole number from 1 to {MAX_DAILY_LLM_CALLS}"
        )
    return int(raw)


def _replay_clock(raw: str | None) -> time | None:
    """Parse REPLAY_CLOCK (HH:MM, India time): pins the recorded-day clock for screenshots.

    Raises:
        RuntimeError: unless it is a valid 24-hour HH:MM time.
    """
    if raw is None or raw.strip() == "":
        return None
    text = raw.strip()
    try:
        if len(text) != len("HH:MM") or text[2] != ":":
            raise ValueError(text)
        return time.fromisoformat(text)
    except ValueError as exc:
        raise RuntimeError("REPLAY_CLOCK must be HH:MM (India time), e.g. 13:05") from exc
