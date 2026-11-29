"""Backfill OpenAQ hourly PM2.5 for one location and date range (needs OPENAQ_API_KEY).

Every response is saved byte for byte with its SHA-256 before it is parsed. Each PM2.5 sensor
becomes a canonical extract with one row per hour of the range: hours OpenAQ does not return
stay as missing rows, and QA-flagged or partial hours keep their status. Nothing is filled or
smoothed. The key is sent only as a request header and is never written to disk.

    OPENAQ_API_KEY=... uv run python tools/openaq_backfill.py --location 235 \
        --from 2026-11-12 --to 2026-11-13 --out data/raw/openaq-235
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import os
import sys
from collections.abc import Callable
from datetime import UTC, date, datetime, time, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit
from zoneinfo import ZoneInfo

import httpx

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.adapters import ALLOWED_HOSTS  # noqa: E402  # Add the repo to sys.path first.
from app.adapters.cpcb import BASE, parse_hours, pm25_sensor_ids  # noqa: E402  # Add the repo to sys.path first.
from app.models import Hour  # noqa: E402  # Add the repo to sys.path first.
from tools.check_archive import FIELDS  # noqa: E402  # Add the repo to sys.path first.

ZONE = ZoneInfo("Asia/Kolkata")
PAGE_LIMIT = 1000
SOURCE_ID = "obs.openaq"


class BackfillError(RuntimeError):
    """A refused or failed backfill; nothing partial is reported as complete."""


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _iso_z(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat().replace("+00:00", "Z")


class Recorder:
    """GETs allowlisted HTTPS URLs and keeps each response's exact bytes and hash."""

    def __init__(self, client: httpx.Client, key: str, out: Path) -> None:
        """Store the client, the key (header only) and the output folder."""
        self.client = client
        self.key = key
        self.out = out
        self.files: list[dict[str, object]] = []

    def get(self, url: str, name: str, params: dict[str, str] | None = None) -> tuple[Any, str]:
        """Return the parsed body and the SHA-256 of the saved raw bytes.

        Raises:
            BackfillError: for a host outside the allowlist or a non-200 response.
        """
        parts = urlsplit(url)
        if parts.scheme != "https" or parts.hostname not in ALLOWED_HOSTS:
            raise BackfillError(f"host not allowed: {parts.hostname}")
        response = self.client.get(url, params=params, headers={"X-API-Key": self.key})
        if response.status_code != httpx.codes.OK:
            raise BackfillError(f"{parts.path} answered {response.status_code}")
        raw = response.content
        (self.out / name).write_bytes(raw)
        digest = _sha(raw)
        self.files.append(
            {"path": name, "url": url, "params": params or {}, "bytes": len(raw), "sha256": digest}
        )
        return json.loads(raw), digest


def backfill(
    location_id: int,
    start: date,
    end_exclusive: date,
    *,
    key: str,
    out: Path,
    client: httpx.Client,
    now: Callable[[], datetime] = lambda: datetime.now(UTC),
) -> dict[str, object]:
    """Fetch, save and grid every PM2.5 sensor's hours for [start, end_exclusive) in IST.

    Raises:
        BackfillError: without a key, for an empty range, a refused host or a failed request.
    """
    if not key:
        raise BackfillError("OPENAQ_API_KEY is not set; nothing was fetched")
    if end_exclusive <= start:
        raise BackfillError("the date range is empty")
    out.mkdir(parents=True, exist_ok=True)
    rec = Recorder(client, key, out)
    first = datetime.combine(start, time(0, 0), tzinfo=ZONE)
    last = datetime.combine(end_exclusive, time(0, 0), tzinfo=ZONE)
    retrieved = now()
    sensors_body, _ = rec.get(f"{BASE}/locations/{location_id}/sensors", "sensors.json")
    extracts = []
    for sid in pm25_sensor_ids(sensors_body):
        by_start: dict[datetime, tuple[Hour, str]] = {}
        page = 1
        while True:
            params = {
                "datetime_from": _iso_z(first),
                "datetime_to": _iso_z(last),
                "limit": str(PAGE_LIMIT),
                "page": str(page),
            }
            body, digest = rec.get(
                f"{BASE}/sensors/{sid}/hours", f"hours-{sid}-p{page}.json", params
            )
            for hour in parse_hours(body, retrieved):
                if first <= hour.start < last:
                    by_start[hour.start.astimezone(UTC)] = (hour, digest)
            rows = body.get("results", []) if isinstance(body, dict) else []
            if len(rows) < PAGE_LIMIT:
                break
            page += 1
        extracts.append(_grid(sid, first, last, by_start, retrieved, out))
    manifest: dict[str, object] = {
        "tool": "tools/openaq_backfill.py",
        "location_id": location_id,
        "range_ist": [first.isoformat(), last.isoformat()],
        "retrieved_at_utc": _iso_z(retrieved),
        "evidence_kind": "archived observation",
        "raw": rec.files,
        "extracts": extracts,
    }
    (out / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return manifest


def _grid(
    sid: int,
    first: datetime,
    last: datetime,
    by_start: dict[datetime, tuple[Hour, str]],
    retrieved: datetime,
    out: Path,
) -> dict[str, object]:
    """One row per hour of the range; absent hours are kept as missing rows."""
    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(FIELDS)
    missing: list[list[str]] = []
    statuses: dict[str, int] = {}
    cursor = first
    while cursor < last:
        end = cursor + timedelta(hours=1)
        found = by_start.get(cursor.astimezone(UTC))
        if found is None:
            missing.append([cursor.isoformat(), end.isoformat()])
            value, status, digest = "", "missing", ""
        else:
            hour, digest = found
            value = "" if hour.value is None else str(hour.value)
            status = hour.quality
        statuses[status] = statuses.get(status, 0) + 1
        writer.writerow(
            [
                f"OpenAQ sensor {sid}",
                cursor.isoformat(),
                end.isoformat(),
                "PM2.5",
                value,
                "µg/m³",
                status,
                "archived observation",
                SOURCE_ID,
                f"{BASE}/sensors/{sid}/hours",
                retrieved.astimezone(ZONE).date().isoformat(),
                digest,
            ]
        )
        cursor = end
    data = buffer.getvalue().encode("utf-8")
    name = f"openaq-sensor-{sid}.csv"
    (out / name).write_bytes(data)
    return {
        "sensor_id": sid,
        "path": name,
        "bytes": len(data),
        "sha256": _sha(data),
        "slots": sum(statuses.values()),
        "statuses": statuses,
        "missing": missing,
    }


def main(argv: list[str] | None = None) -> int:
    """CLI entry point; exits 2 without a key and 1 on any refused or failed request."""
    parser = argparse.ArgumentParser(description="Backfill OpenAQ hourly PM2.5 for a location.")
    parser.add_argument("--location", type=int, required=True, help="OpenAQ location ID")
    parser.add_argument("--from", dest="start", type=date.fromisoformat, required=True)
    parser.add_argument("--to", dest="end", type=date.fromisoformat, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args(argv)
    key = os.environ.get("OPENAQ_API_KEY", "")
    if not key:
        print("OPENAQ_API_KEY is not set; nothing was fetched.", file=sys.stderr)
        return 2
    try:
        with httpx.Client(timeout=30.0, follow_redirects=False) as client:
            manifest = backfill(
                args.location, args.start, args.end, key=key, out=args.out, client=client
            )
    except (BackfillError, httpx.HTTPError) as exc:
        print(f"backfill failed: {exc}", file=sys.stderr)
        return 1
    for extract in manifest["extracts"]:  # type: ignore[attr-defined]  # Manifest extracts are a list.
        print(f"{extract['path']}: {extract['slots']} hours, {len(extract['missing'])} missing")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
