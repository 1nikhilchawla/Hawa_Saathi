"""Import a manually downloaded portal CSV (hourly station readings, hour-ending labels).

The raw file is kept byte for byte and hashed; one station column becomes a canonical extract
with the same columns as `data/archive/*.csv`. Empty cells stay as missing hours: nothing is
filled, smoothed or rounded. A manifest records both hashes, the coverage and every gap.

    uv run python tools/import_portal.py data/raw/delhi-pm25-2026-11-12.csv \
        --station "Dwarka-Sector 8, Delhi - DPCC" --source-id obs.dwarka.nov \
        --source-url https://airquality.aqmsat.com/downloads --retrieved 2026-11-22 \
        --out data/archive/dwarka-sector-8-pm25-2026-11-12.csv
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import sys
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tools.check_archive import FIELDS  # noqa: E402  # Add the repo to sys.path first.

ZONE = ZoneInfo("Asia/Kolkata")
UNIT = "µg/m³"


@dataclass(frozen=True)
class Imported:
    """The canonical extract bytes and its manifest."""

    extract: bytes
    manifest: dict[str, object]


def sha256(data: bytes) -> str:
    """Hex SHA-256 of raw bytes."""
    return hashlib.sha256(data).hexdigest()


def import_portal(
    raw: bytes,
    *,
    raw_path: str,
    station: str,
    source_id: str,
    source_url: str,
    retrieved_on: str,
) -> Imported:
    """Build the station extract from a portal export without changing any published value.

    Raises:
        ValueError: unknown units or timestamp semantics, a missing or duplicated station
            column, a broken hourly sequence or an invalid concentration.
    """
    raw_sha = sha256(raw)
    credit, *lines = raw.decode("utf-8-sig").splitlines()
    if UNIT not in credit or "hour-ending" not in credit:
        raise ValueError("unknown units or timestamp semantics in the credit line")
    reader = csv.DictReader(lines)
    if reader.fieldnames is None or reader.fieldnames.count(station) != 1:
        raise ValueError(f"expected exactly one column named {station!r}")
    hours = _station_hours(reader, station)
    if not hours:
        raise ValueError("the export has no rows")
    extract = _extract(hours, station, (source_id, source_url, retrieved_on, raw_sha))
    first, expected = hours[0][0], hours[-1][1]
    missing = [[start.isoformat(), end.isoformat()] for start, end, text in hours if not text]
    reported = len(hours) - len(missing)
    manifest: dict[str, object] = {
        "source_id": source_id,
        "evidence_kind": "archived observation",
        "station_column_exact": station,
        "credit_as_downloaded": credit,
        "source_url": source_url,
        "retrieved_on_ist": retrieved_on,
        "timestamp_semantics": "hour-ending labels, local IST; interval start = end minus one hour",
        "coverage_start": first.isoformat(),
        "coverage_end_exclusive": expected.isoformat(),
        "slots": reported + len(missing),
        "reported": reported,
        "missing": missing,
        "raw": {"path": raw_path, "bytes": len(raw), "sha256": raw_sha},
        "derived": {"bytes": len(extract), "sha256": sha256(extract)},
    }
    return Imported(extract, manifest)


Hour = tuple[datetime, datetime, str]


def _station_hours(reader: csv.DictReader[str], station: str) -> list[Hour]:
    """Each hour's interval and the station's cell as published, in file order.

    Raises:
        ValueError: a broken hourly sequence or an invalid concentration.
    """
    hours: list[Hour] = []
    expected: datetime | None = None
    for row in reader:
        end = datetime.strptime(row["hour_ending"], "%Y-%m-%d %H:%M").replace(tzinfo=ZONE)
        start = end - timedelta(hours=1)
        if expected is not None and start != expected:
            raise ValueError(f"hourly sequence breaks at {start.isoformat()}")
        expected = end
        text = (row[station] or "").strip()
        if text:
            _check_concentration(text)
        hours.append((start, end, text))
    return hours


def _check_concentration(text: str) -> None:
    """A published cell must be a finite, non-negative number; it is never rounded or changed.

    Raises:
        ValueError: for anything else.
    """
    try:
        value = Decimal(text)
    except InvalidOperation as exc:
        raise ValueError(f"invalid concentration {text!r}") from exc
    if not value.is_finite() or value < 0:
        raise ValueError(f"invalid concentration {text!r}")


def _extract(hours: list[Hour], station: str, provenance: tuple[str, str, str, str]) -> bytes:
    """The canonical extract: archive columns, one row per hour, empty cells kept as missing."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(FIELDS)
    for start, end, text in hours:
        writer.writerow(
            [
                station,
                start.isoformat(),
                end.isoformat(),
                "PM2.5",
                text,
                UNIT,
                "reported" if text else "missing",
                "archived observation",
                *provenance,
            ]
        )
    return buffer.getvalue().encode("utf-8")


def main(argv: list[str] | None = None) -> int:
    """Import one station column and write the extract plus `<extract>.manifest.json`."""
    parser = argparse.ArgumentParser(description="Import one station column from a portal CSV.")
    parser.add_argument("raw", type=Path, help="the portal CSV exactly as downloaded")
    parser.add_argument("--station", required=True, help="exact station column name")
    parser.add_argument("--source-id", required=True)
    parser.add_argument("--source-url", required=True)
    parser.add_argument("--retrieved", required=True, help="retrieval date, YYYY-MM-DD (IST)")
    parser.add_argument("--out", type=Path, required=True, help="extract CSV to write")
    args = parser.parse_args(argv)
    raw = args.raw.read_bytes()
    try:
        raw_path = args.raw.resolve().relative_to(ROOT).as_posix()
    except ValueError:
        raw_path = args.raw.name
    try:
        result = import_portal(
            raw,
            raw_path=raw_path,
            station=args.station,
            source_id=args.source_id,
            source_url=args.source_url,
            retrieved_on=args.retrieved,
        )
    except ValueError as exc:
        print(f"import refused: {exc}", file=sys.stderr)
        return 1
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_bytes(result.extract)
    derived = {"path": args.out.as_posix(), "bytes": len(result.extract)}
    manifest = {**result.manifest, "derived": {**derived, "sha256": sha256(result.extract)}}
    Path(f"{args.out}.manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    print(f"{args.out}: {result.manifest['reported']} of {result.manifest['slots']} hours reported")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
