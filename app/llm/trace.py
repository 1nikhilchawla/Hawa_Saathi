"""Development-only record of AI calls (`AI_TRACE_DIR`), used for the demo video's trace panels.

Each provider call writes `<task>-<n>.json` with the system prompt, the user payload exactly as
sent (already redacted, allow-listed or reduced to IDs by the task) and the model's JSON reply
with the validators' verdict. The key, the HTTP headers and the user's original text are never
part of any record, because none of them reaches this function.
"""

from __future__ import annotations

import json
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from app.models import AIResult


def write_trace(
    directory: Path,
    task: str,
    system: str,
    payload: Mapping[str, Any],
    reply: Mapping[str, Any] | None,
    result: AIResult,
) -> Path:
    """Write one call's redacted request and validated reply; return the file written."""
    directory.mkdir(parents=True, exist_ok=True)
    number = len(list(directory.glob(f"{task}-*.json"))) + 1
    record = {
        "task": task,
        "n": number,
        "request": {"system": system, "user": dict(payload)},
        "response": None if reply is None else dict(reply),
        "validated": {"mode": result.mode, "reason": result.reason},
    }
    path = directory / f"{task}-{number}.json"
    path.write_text(json.dumps(record, ensure_ascii=False, indent=1), encoding="utf-8")
    return path
