"""Loader for the frozen Anand Vihar station extract (`obs.av.nov`).

The CSV uses hour-ending labels converted to half-open IST intervals `[start, end)`. The loader
rejects anything that would make arithmetic unsafe: missing time zones, non-hour intervals,
duplicate starts, wrong units, negative or non-finite values. It never fills the missing hour.
"""

from __future__ import annotations

import csv
import io
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from functools import lru_cache
from pathlib import Path
from typing import Final

from app.config import DATA_DIR
from app.models import Dec, Hour, Quality

ARCHIVE_PATH = DATA_DIR / "archive" / "anand-vihar-pm25-2026-11-12.csv"
STATION_NAME = "Anand Vihar, Delhi - DPCC"
STATION_ID = "av_dpcc"
SOURCE_ID = "obs.av.nov"
UNIT: Final = "µg/m³"
IST_OFFSET = timedelta(hours=5, minutes=30)
FIELDS = (
    "station_name",
    "interval_start_ist",
    "interval_end_ist",
    "pollutant",
    "value",
    "unit",
    "status",
    "evidence_kind",
    "source_id",
    "source_url",
    "retrieved_on_ist",
    "source_sha256",
)


class ArchiveError(ValueError):
    """The archive violates the CSV contract."""


def _aware(text: str, where: str) -> datetime:
    """Parse an ISO-8601 timestamp that must carry the +05:30 offset.

    Raises:
        ArchiveError: if the timestamp is naive or uses another offset.

    """
    try:
        stamp = datetime.fromisoformat(text)
    except ValueError as exc:
        raise ArchiveError(f"{where}: bad timestamp") from exc
    if stamp.tzinfo is None or stamp.utcoffset() != IST_OFFSET:
        raise ArchiveError(f"{where}: timestamp must carry the +05:30 offset")
    return stamp


def _value(text: str, status: str, where: str) -> Decimal | None:
    """Return the decimal value, or None only for a row whose status is missing.

    Raises:
        ArchiveError: if value and status disagree or the value is invalid.

    """
    if status not in ("reported", "missing"):
        raise ArchiveError(f"{where}: unknown status")
    if (text == "") != (status == "missing"):
        raise ArchiveError(f"{where}: value must be empty if and only if status is missing")
    if text == "":
        return None
    try:
        parsed = Decimal(text)
    except InvalidOperation as exc:
        raise ArchiveError(f"{where}: value is not a decimal") from exc
    if not parsed.is_finite() or parsed < 0:
        raise ArchiveError(f"{where}: value must be finite and nonnegative")
    return parsed


def parse_archive(text: str) -> tuple[Hour, ...]:
    """Parse station-extract CSV text into ordered, validated hours.

    A published zero is kept as a QA-flagged (`suspect`) observation, never as missing.

    Raises:
        ArchiveError: on any contract violation.

    """
    reader = csv.reader(io.StringIO(text, newline=""))
    header = next(reader, None)
    if header is None or tuple(header) != FIELDS:
        raise ArchiveError("unexpected header")
    hours: list[Hour] = []
    seen: set[datetime] = set()
    for line_no, row in enumerate(reader, start=2):
        where = f"line {line_no}"
        if len(row) != len(FIELDS):
            raise ArchiveError(f"{where}: wrong column count")
        rec = dict(zip(FIELDS, row, strict=True))
        if rec["station_name"] != STATION_NAME or rec["pollutant"] != "PM2.5":
            raise ArchiveError(f"{where}: unexpected station or pollutant")
        if rec["unit"] != UNIT:
            raise ArchiveError(f"{where}: unit must be {UNIT}")
        if rec["evidence_kind"] != "archived observation" or rec["source_id"] != SOURCE_ID:
            raise ArchiveError(f"{where}: unexpected evidence label or source")
        start = _aware(rec["interval_start_ist"], where)
        end = _aware(rec["interval_end_ist"], where)
        if end - start != timedelta(hours=1):
            raise ArchiveError(f"{where}: interval must be exactly one hour")
        if start in seen:
            raise ArchiveError(f"{where}: duplicate interval start")
        if hours and start <= hours[-1].start:
            raise ArchiveError(f"{where}: rows must be in time order")
        seen.add(start)
        value = _value(rec["value"], rec["status"], where)
        if value is None:
            quality: Quality = "missing"
        elif value == 0:
            quality = "suspect"
        else:
            quality = "reported"
        hours.append(
            Hour(
                station_id=STATION_ID,
                parameter="pm25",
                unit=UNIT,
                start=start,
                end=end,
                value=value,
                source_id=SOURCE_ID,
                evidence_kind="archived observation",
                coverage_pct=None,
                quality=quality,
            )
        )
    if not hours:
        raise ArchiveError("no rows")
    return tuple(hours)


@lru_cache(maxsize=1)
def load_archive(path: Path = ARCHIVE_PATH) -> tuple[Hour, ...]:
    """Load the shipped extract once per process."""
    return parse_archive(path.read_text(encoding="utf-8"))


def hour_id(hour: Hour) -> str:
    """Return a stable input ID for one hour, e.g. `obs.av.nov:2026-11-12T08:00:00+05:30`."""
    return f"{hour.source_id}:{hour.start.isoformat()}"


def concentration_only(hour: Hour) -> dict[str, str | None]:
    """Describe a station hour as what it is: a mass concentration, never an index.

    Returns the value with its unit and an explicit `index: None` so no caller can present a single
    PM hour as an Indian AQI (NAQI) category.
    """
    value: Dec | None = hour.value
    return {
        "value": None if value is None else format(value, "f"),
        "unit": hour.unit,
        "kind": "hourly PM2.5 mass concentration",
        "index": None,
    }


class IneligibleIndexError(ValueError):
    """An index value was offered for an ineligible use."""


def naqi_category(
    value: int, index_kind: str, bands: tuple[tuple[Decimal, Decimal, str], ...]
) -> str:
    """Return the NAQI category for a separately sourced Indian AQI value.

    Raises:
        IneligibleIndexError: if the value is a US AQI, a PM concentration or anything but an
            Indian NAQI, or lies outside every band.

    """
    if index_kind != "naqi_india":
        raise IneligibleIndexError(
            "only a separately sourced Indian NAQI value can take an NAQI category"
        )
    for lo, hi, label in bands:
        if lo <= value <= hi:
            return label
    raise IneligibleIndexError("value outside NAQI bands")
