"""Shared fixtures. All tests run offline; network transports are mocked."""

from __future__ import annotations

from collections.abc import Sequence
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest

from app.adapters.archive import IST_OFFSET, load_archive
from app.models import Hour

IST = timezone(IST_OFFSET)


def ist(hhmm: str, day: int = 12) -> datetime:
    """Return an aware IST datetime on 2026-11-<day> for 'HH:MM'."""
    h, m = (int(x) for x in hhmm.split(":"))
    return datetime(2026, 11, day, h, m, tzinfo=IST)


def make_hours(values: Sequence[str | None], start_hour: int = 0) -> tuple[Hour, ...]:
    """Build synthetic contiguous hours from decimal strings (None = missing)."""
    out = []
    first = ist(f"{start_hour:02d}:00")
    for i, raw in enumerate(values):
        start = first + timedelta(hours=i)
        out.append(
            Hour(
                station_id="test",
                parameter="pm25",
                unit="µg/m³",
                start=start,
                end=start + timedelta(hours=1),
                value=None if raw is None else Decimal(raw),
                source_id="obs.av.nov",
                evidence_kind="archived observation",
                coverage_pct=None,
                quality="missing" if raw is None else "reported",
            )
        )
    return tuple(out)


@pytest.fixture
def archive() -> tuple[Hour, ...]:
    """The shipped Anand Vihar extract."""
    return load_archive()
