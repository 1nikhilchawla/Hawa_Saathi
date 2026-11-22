"""Verify the archived Anand Vihar observation and the reference scenario figures.

Run with Python 3.11+ and an IANA time-zone database. With --write, recreate
the station extract from the original city export. No network or API key needed.
"""

import argparse
import csv
import hashlib
import io
import json
from datetime import datetime, timedelta
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/delhi-pm25-2026-11-12.csv"
OUT = ROOT / "data/archive/anand-vihar-pm25-2026-11-12.csv"
PROVENANCE = ROOT / "data/provenance.json"
STATION = "Anand Vihar, Delhi - DPCC"
RAW_SHA = "748c823ea5b3469a300379694d292eeee87819fc91aa300550aa10d1756d1c4f"
EXTRACT_SHA = "cc5c5ca74ab1c958106d50cbadb89804509edb712c765260126f937e8c82734f"
SOURCE = "https://airquality.aqmsat.com/downloads"
FIELDS = [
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
]


def build_extract() -> tuple[bytes, dict[str, Decimal]]:
    """Return the canonical station CSV and observed values keyed by hour start."""
    blob = RAW.read_bytes()
    if hashlib.sha256(blob).hexdigest() != RAW_SHA:
        raise ValueError("The frozen raw export changed")
    credit, *lines = blob.decode("utf-8-sig").splitlines()
    if "µg/m³" not in credit or "hour-ending" not in credit:
        raise ValueError("Unknown units or timestamp semantics")
    reader = csv.DictReader(lines)
    if reader.fieldnames is None or reader.fieldnames.count(STATION) != 1:
        raise ValueError("Expected exactly one matching station")

    buffer = io.StringIO(newline="")
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(FIELDS)
    values: dict[str, Decimal] = {}
    zone = ZoneInfo("Asia/Kolkata")
    first_start = datetime(2026, 11, 12, tzinfo=zone)
    expected_start = first_start
    for row in reader:
        end = datetime.strptime(row["hour_ending"], "%Y-%m-%d %H:%M").replace(tzinfo=zone)
        start = end - timedelta(hours=1)
        if start != expected_start:
            raise ValueError("Unexpected hourly sequence")
        expected_start = end
        concentration = row[STATION].strip()
        if concentration:
            parsed = Decimal(concentration)
            if not parsed.is_finite() or parsed < 0:
                raise ValueError("Invalid concentration")
            values[start.strftime("%H:%M")] = parsed
        writer.writerow(
            [
                STATION,
                start.isoformat(),
                end.isoformat(),
                "PM2.5",
                concentration,
                "µg/m³",
                "reported" if concentration else "missing",
                "archived observation",
                "obs.av.nov",
                SOURCE,
                "2026-11-22",
                RAW_SHA,
            ]
        )
    if expected_start != first_start + timedelta(days=1) or len(values) != 23 or "11:00" in values:
        raise ValueError("Unexpected coverage or missing hour for this edition")
    return buffer.getvalue().encode("utf-8"), values


def verify_figures(values: dict[str, Decimal]) -> None:
    """Check four worked examples with independent decimal arithmetic."""
    before = values["08:00"] * Decimal("0.5")
    after = values["14:00"] * Decimal("0.5")
    if (before, after, before - after) != (Decimal("119.5"), Decimal("105.5"), Decimal("14.0")):
        raise ValueError("Contact calculation differs from the reference example")

    car_factor = Decimal("0.00344")
    trip_bounds = tuple(car_factor * km for km in (4, 6))
    displayed = tuple(x.quantize(Decimal(".001"), rounding=ROUND_HALF_UP) for x in trip_bounds)
    if displayed != (Decimal(".014"), Decimal(".021")) or trip_bounds != (
        Decimal(".01376"),
        Decimal(".02064"),
    ):
        raise ValueError("Vehicle example differs from the cited inventory-factor result")

    solid_mean, solid_sd = Decimal("8.1"), Decimal("4.4")
    lpg_mean, lpg_sd = Decimal("1.8"), Decimal("2.4")
    solid_kg, lpg_kg = Decimal("1.00"), Decimal("0.20")
    low = solid_kg * max(Decimal(0), solid_mean - solid_sd) - lpg_kg * (lpg_mean + lpg_sd)
    central = solid_kg * solid_mean - lpg_kg * lpg_mean
    high = solid_kg * (solid_mean + solid_sd) - lpg_kg * max(Decimal(0), lpg_mean - lpg_sd)
    if (low, central, high) != (Decimal("2.86"), Decimal("7.74"), Decimal("12.50")):
        raise ValueError("Cooking sensitivity differs from the reference example")

    volume = Decimal(4) * Decimal(3) * Decimal("2.5")
    cadr = volume * Decimal(5)
    if (volume, cadr) != (30, 150):
        raise ValueError("Room-sizing example differs from the reference example")
    print(f"Errand: {before:.1f} vs {after:.1f}; {before - after:.1f} µg·h/m³ less.")
    print(f"Trip: {displayed[0]:.3f}–{displayed[1]:.3f} g direct tailpipe PM2.5.")
    print(f"Meal: {central:.2f} g; sensitivity {low:.2f}–{high:.2f} g.")
    print(f"Room: {volume:.0f} m³; illustrative operating smoke CADR {cadr:.0f} m³/h.")


def main() -> None:
    """Validate bytes and metadata, optionally regenerate, then check the maths."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true", help="regenerate the canonical station CSV")
    args = parser.parse_args()
    generated, values = build_extract()
    if hashlib.sha256(generated).hexdigest() != EXTRACT_SHA:
        raise ValueError("Transformation did not reproduce the frozen extract")
    if args.write:
        OUT.write_bytes(generated)
    if OUT.read_bytes() != generated:
        raise ValueError("On-disk extract differs from the original export")
    provenance = json.loads(PROVENANCE.read_text(encoding="utf-8"))
    if (provenance["raw"]["sha256"], provenance["derived"]["sha256"]) != (RAW_SHA, EXTRACT_SHA):
        raise ValueError("Provenance and file digests disagree")
    print("24 hourly slots; 23 reported; 11:00–12:00 IST missing. Raw and extract verified.")
    verify_figures(values)


if __name__ == "__main__":
    main()
