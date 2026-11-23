# Manual checks

Only results that a person (or the build agent, where stated) actually observed are recorded
here. Anything not yet done says so.

## R30 keyboard, zoom and teach-back

Status: **human check pending.** Automated part (jest-axe on every screen, one `h1`,
landmarks, skip link, emergency focus) runs in `web/src/App.test.tsx`.

Agent-run probe, 23 Nov 2026 (automated, not a human check): Chrome, built app served by
FastAPI. Keyboard only (Tab/Enter) from `#/profile`: 30 tab stops reach "Build my plan"; Enter
opens Today; Tab reaches the errand's "I can't change this" and Enter pins it ("No change
claimed" shown). Every focused control had a computed outline except the two `type="time"`
inputs, where Chrome shows focus with its native highlighted time segment and the outline check
cannot see it. At a 640 px wide viewport (200 % zoom of 1280 px) Today has no horizontal
overflow (scrollWidth − clientWidth = 0). Teach-back and screen-reader use: not done.

## A08 live canary

Status: not run. The owner chose to skip the paid model call at the P4 STOP (22 Nov 2026), and no
`ANTHROPIC_API_KEY` or `XAI_API_KEY` exists on the build machine. To run it later:
`ENABLE_PAID_AI=true` plus a key in `.env`, then `uv run python tools/live_smoke.py --paid`.

## Hindi language review

Status: pending. All Hindi strings (help copy, clause bank, passages, UI) are drafts.

## Clinical review of emergency copy

Status: pending. Emergency and urgent templates are marked "clinical and language review
pending"; no reviewer has signed off.

## Screen reader

Status: pending — not yet performed.

## E02 timings, bundle, Lighthouse and coverage

Recorded by the build agent on the Windows build machine, 23 Nov 2026 (local runs; GitHub Actions
has not run because no remote is configured, so no CI timings exist yet).

| Measure | Result | How |
|---|---|---|
| Coverage, `app/calculators` | 94 % (gate ≥ 80 %) | `make check` → `coverage report --include=app/calculators/*` |
| Coverage, `app/safety` | 94 % (gate ≥ 80 %) | same, `--include=app/safety/*` |
| Coverage, all of `app` | 91 % | `pytest --cov=app` |
| Initial route JS | 61.5 KiB gzip (budget 200 KiB) | `npm run size` |
| Lazy chunks / fonts | 1.8 KiB gzip / 141.7 KiB raw | `npm run size` |
| Lighthouse accessibility | 100 (gate ≥ 95); best practices 100 | `npx @lhci/cli@0.15.1 autorun`, Lighthouse 12.6.1, local Chrome |
| Playwright E01 | passed (local Chrome channel) | `PW_CHANNEL=chrome npx playwright test` |

Latency, `python tools/bench.py`, in-process ASGI, n = 20 per cohort:

| Cohort | Label | p50 ms | p95 ms |
|---|---|---:|---:|
| replay GET /v1/replay | real (in-process) | 1.65 | 2.20 |
| archive plan, fresh | real (in-process) | 4.43 | 5.81 |
| explain, template | real (in-process) | 4.18 | 4.79 |
| explain, model fresh | mocked provider | 4.96 | 6.13 |
| explain, model cached | mocked provider | 4.41 | 5.07 |
| latest plan | mocked upstreams | 8.17 | 9.48 |

No real provider or live data API latency has been measured.
