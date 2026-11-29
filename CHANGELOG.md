# Changelog

## 0.2.1 (2026-11-28)

- **Repository size cleanup.** The demo MP4 (36.7 MB) and the 71 PNG screenshots were removed
  from the whole Git history: `size-pack` went from 52.39 MiB to 2.51 MiB. The README links the
  published video instead, and shows twelve WebP screenshots (1.8 MB in total). `make check`
  enforces the size guards with no exemptions (500 KiB per file, 6 MB in total, no media files),
  and CI checks the size of the full history.
- **320 px header fix.** At 320 px, in English and Hindi, the wordmark, the full EN/हिं toggle
  and Get help fit on one line as targets of at least 44 px, with no sideways scroll. Playwright
  layout and axe checks now run at 320 px.
- **README stats.** `make readme-stats` writes the pytest, Vitest, Playwright and risk-map counts
  into a dated verification block; `check_repo` fails when they drift, when a count is typed by hand,
  or when a relative link in the README or `docs/` is broken.
- **AI on at the live app.** Redeployed with `ANTHROPIC_API_KEY` as a deployment secret,
  `ENABLE_PAID_AI` set to `true` and `DAILY_LLM_CALLS` at 300; the verification page records the dated `GET /v1/status`
  and one live Ask and one live Interpret, both validated model output.
- `/healthz` reports `"build": "0.2.1"`, so a redeploy can be checked.

Earlier changes are described in [`docs/history/FIXES_ROUND4.md`](docs/history/FIXES_ROUND4.md) and
[`docs/history/BUILD_LOG.md`](docs/history/BUILD_LOG.md).
