"""Run the app for the demo video: paid AI on, a hard call cap and a pinned replay clock.

Usage: uv run python video/serve.py <max_ai_calls> [trace_dir]

The key is read from `.env` into this process only; it is never written or printed. The server's
daily cap (`DAILY_LLM_CALLS`) is set to `max_ai_calls`, so a take can never spend more than the
calls left in the video budget. `REPLAY_CLOCK=10:30` keeps the recorded hour the same in every
take. With `trace_dir`, each AI call's redacted request and validated reply is written there.
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> None:
    """Load `.env`, apply the video overrides and start uvicorn on 127.0.0.1:8000."""
    if len(sys.argv) < 2 or not sys.argv[1].isdigit() or int(sys.argv[1]) < 1:
        raise SystemExit("usage: video/serve.py <max_ai_calls (1 or more)> [trace_dir]")
    for line in (ROOT / ".env").read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            name, value = line.split("=", 1)
            os.environ.setdefault(name.strip(), value.strip())
    os.environ.update(
        {"ENABLE_PAID_AI": "true", "DAILY_LLM_CALLS": sys.argv[1], "REPLAY_CLOCK": "10:30"}
    )
    if len(sys.argv) > 2:
        os.environ["AI_TRACE_DIR"] = sys.argv[2]
    os.chdir(ROOT)
    sys.path.insert(0, str(ROOT))
    import uvicorn

    uvicorn.run("app.main:app", host="127.0.0.1", port=8000, workers=1, server_header=False)


if __name__ == "__main__":
    main()
