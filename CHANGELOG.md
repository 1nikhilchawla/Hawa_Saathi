# Changelog

## 0.2.2 (2026-11-29)

- Put the product and setup first in the README. Moved verification evidence, screenshots, and historical records to their own pages.
- Fixed loading buttons, stale browser results, malformed provider and feed data, retry deadlines, and tooling failures. The cached benchmark now warms the same request before timing.
- Latest requests assemble one plan. Freshness compares mean concentration over the candidate windows with the station-to-model concentration gap. Feed-only responses distinguish an unassessed comparison.

### Verification decisions

- Kept `readme-stats` and `bench-doc` as the entry points for `docs/VERIFICATION.md`. The screenshot gate checks the README and the gallery together.
- Used `mingw32-make` on Windows. Playwright ran in installed Chrome with external HTTP routed to an unused loopback port.
- Scoped Git's `safe.directory` setting to the fresh clone because the scratch drive lacks filesystem ownership metadata.
- Preserved xAI refusal and truncation precedence. Malformed optional feed values use the existing fallbacks.
- Latest validates household receipts before fetching either feed. An accepted forecast reuses its ranking in the single final plan assembly.
- Existing freshness warnings take precedence over the feed-only comparison qualifier. `make fixtures` regenerated the original bytes.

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
