"""SIZE-03: fail when the packed Git history is over `max_pack_bytes`.

CI runs it on a full-history checkout (`fetch-depth: 0`, where every object arrives in one pack),
right after printing `git count-objects -vH`:

    git count-objects -v | python3 tools/check_pack_size.py

Standard library only, so it runs before any dependency is installed. Exit status 0 within the
limit, 1 over it.
"""

from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def limit_bytes() -> int:
    """`max_pack_bytes` from config/constants.json (the only authored place for numbers)."""
    constants = json.loads((ROOT / "config" / "constants.json").read_text(encoding="utf-8"))
    entry = next(e for e in constants["entries"] if e["name"] == "max_pack_bytes")
    return int(entry["value"])


def pack_bytes(report: str) -> int:
    """Bytes in packs, from `git count-objects -v` output (git reports `size-pack` in KiB)."""
    match = re.search(r"^size-pack: (\d+)$", report, re.MULTILINE)
    if match is None:
        raise ValueError("no size-pack line in the `git count-objects -v` output")
    return int(match.group(1)) * 1024


def main(report: str) -> int:
    """Print the packed size against the limit; return 0 within it and 1 over it."""
    size, limit = pack_bytes(report), limit_bytes()
    verdict = "within the limit" if size <= limit else "OVER THE LIMIT"
    print(f"size-pack: {size} bytes; max_pack_bytes: {limit} bytes; {verdict}")
    return 0 if size <= limit else 1


if __name__ == "__main__":
    raise SystemExit(main(sys.stdin.read()))
