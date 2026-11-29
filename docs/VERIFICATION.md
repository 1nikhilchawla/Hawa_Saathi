# Verification

This page records the checks, measurements and release evidence for Hawa Saathi.

## Verification evidence

`make check` runs every functional gate offline. These are the latest real local results
(28 Nov 2026, after the round-4 fixes in [`history/FIXES_ROUND4.md`](history/FIXES_ROUND4.md)):

| Parameter | What runs | Latest result |
|---|---|---|
| Code quality | ruff, ruff format, mypy --strict, tsc, ESLint (`react/no-danger`), Prettier, `check_repo.py` (docstrings including nested functions, JSDoc, functions ≤ 60 lines and React components ≤ 250, source IDs, a complete risk map, no work markers, UI fixtures in sync, verification counts and documentation links) | all clean |
| Security | pip-audit, npm audit, bandit, size/origin/MIME/rate/injection/privacy tests, header assertions, no `Server` header, HSTS behind HTTPS, `/v1/status` returns names only (no key), hazards in a pasted notice screened, safety gate before the rate limiter (an emergency is never answered with 429), secret pattern scan of tree and history | pip-audit: no known vulnerabilities; npm audit: 0; bandit: no issues; gitleaks 8.30.1: no leaks in the full history or in the files to be committed (one reviewed false positive in `.gitleaksignore`) |
| Efficiency | zero-model-call and cache-hit tests, cache TTL/reset tests, daily AI call cap, bundle gate, `tools/bench.py` | initial JS 88.0 KiB gzip (budget 200); lazy chunks 21.2 KiB across 6 chunks, including the Hindi dictionary (fetched only when Hindi is chosen); fonts 87.1 KiB woff2; Lighthouse user flow: first-visit performance 99 (92 before gzip); loading the example plan: CLS 0.001 (was 0.174) and every performance audit passed ([`docs/LIGHTHOUSE.md`](LIGHTHOUSE.md)); JSON, HTML, JS and CSS over 1 KiB are gzipped; timings below |
| Testing | pytest + Hypothesis, coverage gates (calculators, safety, llm, api), Vitest + RTL + jest-axe, Playwright E01 + layout + real-browser axe, `check_archive.py` | every pytest and Vitest test passes in `make check`; Playwright (including CLS < 0.1 while the example plan loads) runs in `make e2e` and CI; counts in the generated block below; coverage total 92 %, calculators 94 %, safety 98 %, llm 90 %, api 94 % |
| Accessibility | jest-axe in jsdom, axe-core 4.12.1 in Chrome via Playwright (every route in English and in Hindi, Help in both language states, the fire emergency in English, English + Hindi and Hindi, at 320, 360 and 1280 px), a 320 px header check (wordmark, EN/हिं and Get help as 44 px targets, no sideways scroll), contrast script, Lighthouse user flow | axe 0 serious/critical in jsdom and in Chrome; Lighthouse accessibility 100 on the first visit and on Today, Ask, RWA and Help with the example plan loaded; A11 renders every screen in Hindi and finds no English outside `lang="en"`; manual screen-reader check pending |
| Problem alignment | [Feature coverage](#feature-coverage) and E01 walks onboarding → example household → every receipt → notice → hazard in Ask → emergency → confirmed exit → offline return | E01 passed. A family's own entries are labelled "Your entry" and change the receipts |

Test counts (generated; `make check` fails when they drift from the suites):

<!-- stats:start (written by `make readme-stats`; do not edit by hand) -->
Counted on 2026-11-29 by `make readme-stats`: **pytest 636** collected, **Vitest 336** run,
**Playwright 15** listed; the risk map in [`tests/risk_map.json`](../tests/risk_map.json) holds **135 IDs**.

| Suite | File | Tests |
|---|---|---:|
| pytest | `test_hazards.py` | 170 |
| pytest | `test_safety.py` | 143 |
| pytest | `test_ai.py` | 122 |
| pytest | `test_data.py` | 59 |
| pytest | `test_calculators.py` | 36 |
| pytest | `test_api.py` | 34 |
| pytest | `test_tooling.py` | 29 |
| pytest | `test_planner.py` | 22 |
| pytest | `test_parity.py` | 21 |
| Vitest | `safety.test.ts` | 254 |
| Vitest | `App.test.tsx` | 50 |
| Vitest | `timeparse.test.ts` | 15 |
| Vitest | `components.test.tsx` | 11 |
| Vitest | `DayChart.test.tsx` | 6 |
| Playwright | `layout.spec.ts` | 7 |
| Playwright | `axe.spec.ts` | 3 |
| Playwright | `perf.spec.ts` | 2 |
| Playwright | `safety.spec.ts` | 2 |
| Playwright | `main.spec.ts` | 1 |
<!-- stats:end -->

<!-- bench:start (written by `make bench-doc`; do not edit by hand) -->
Measured 2026-11-28, Windows 11, Python 3.12.14 with `python tools/bench.py`: in-process ASGI,
n = 20 per cohort. Cohorts that would reach the network are mocked.

| Cohort | Label | p50 ms | p95 ms |
|---|---|---:|---:|
| replay GET /v1/replay | real (in-process) | 3.70 | 6.72 |
| archive plan, fresh | real (in-process) | 7.95 | 9.61 |
| explain, template | real (in-process) | 6.28 | 7.67 |
| explain, model fresh | mocked provider | 6.45 | 8.20 |
| explain, model cached | mocked provider | 6.99 | 10.24 |
| latest plan | mocked upstreams | 11.19 | 15.20 |
<!-- bench:end -->

CI defines the same gates in the [check workflow](../.github/workflows/check.yml), with SHA-pinned actions. The [README badge](../README.md#quality-checks) shows the result.

## Lighthouse

The recorded 28 Nov 2026 user flow scored 99 for first-visit performance and 100 for accessibility across the populated routes. Loading the example plan had CLS 0.001. See the [full Lighthouse result](LIGHTHOUSE.md).

## Live deployment evidence

On LIVE_URL, checked 29 Nov 2026 with `GET /v1/status`: AI is on (`providerEnabled: true`, `mode: model`, `claude-haiku-5-5`, `DAILY_LLM_CALLS=300`).

Two live calls that day, both validated (`lastProvider.outcome: ok`): Interpret turned "School ki chhutti fixed hai, samaan baad mein" into "Fixed: pickup · Can move: errand" under the badge **AI suggestion — confirm**, and Ask answered "Do houseplants clean smoke from a room?" under **AI-written from 3 checked sources**.

Paid calls need a key, `ENABLE_PAID_AI` set to `true` and a daily cap (`DAILY_LLM_CALLS`). The author's local live check (16 calls in total, [`AI_LIVE_CHECK.md`](AI_LIVE_CHECK.md)): on 28 Nov 2026 Interpret, Ask, Explain (English and Hindi) and the RWA notice (English and Hindi) all returned model output that passed the server's validators. AI-on screens: [Interpret](screenshots/ai-interpret-1280.webp), [Ask](screenshots/ai-ask-1280.webp). `GET /v1/status` reports the mode and the last provider outcome.

## Feature coverage

| Clause | Feature (code) | Demo moment | Tests |
|---|---|---|---|
| GenAI-powered | Four tasks on `AIService` in [`app/llm/tasks.py`](../app/llm/tasks.py) (`profile`), [`ask.py`](../app/llm/ask.py), [`explain.py`](../app/llm/explain.py) and [`notice.py`](../app/llm/notice.py), sharing the safety screen, consent, cache and provider call in [`core.py`](../app/llm/core.py), with cache, redaction, rendering and deterministic facts in `app/llm/{cache,redact,render,facts}.py`; validators in [`app/llm/validate.py`](../app/llm/validate.py), provider port [`app/llm/port.py`](../app/llm/port.py), template fallback | Hinglish sentence → typed proposal; explanation `message` with locked numbers | A01–A05, A10 |
| Families and communities | Adult-managed profile ([`web/src/Profile.tsx`](../web/src/Profile.tsx)); RWA notice from public facts (`public_facts` in [`facts.py`](../app/llm/facts.py), [`web/src/Rwa.tsx`](../web/src/Rwa.tsx)) | Notice shows public facts only | A04, A09, R28 |
| Severe winter smog | Archive loader [`app/adapters/archive.py`](../app/adapters/archive.py); order resolver [`app/adapters/orders.py`](../app/adapters/orders.py) | Station hero "PM2.5 at the station · Showing recorded readings from 12 Nov 2026 · live station feed not connected" + Stage III order card | D01, D03, R27 |
| Low-emission routine | `trip_delta`, `meal_delta`, `retime_delta` in [`app/calculators/emissions.py`](../app/calculators/emissions.py) | 0.014–0.021 g car leg → "car still went" 0 g; 7.74 g cooking | C02, C03, R22, R34 |
| Indoor air hacks | Free source-control step (planner); `size_room` in [`app/calculators/indoor.py`](../app/calculators/indoor.py) | 4 × 3 × 2.5 m room → 150 m³/h smoke CADR | C04, R21 |
| Sustainable alternatives | Commute and cooking cards ([`web/src/Today.tsx`](../web/src/Today.tsx)) | Side-by-side receipts | C02, C03 |
| Location + lifestyle | `match_station`, `pin_event`, `rebuild` in [`app/planner.py`](../app/planner.py) | Pinned 15:30 pickup survives every replan | R03, R20, R33, A01 |
| Explains direct impact | `compare_contact`, `rank_windows` in [`app/calculators/exposure.py`](../app/calculators/exposure.py); `render_slot` in [`app/calculators/__init__.py`](../app/calculators/__init__.py) | Best window 25.5 µg·h/m³ less; moving the same walk 0 g | C01, C05, R25, E01 |

Every test ID maps to collected tests in [`tests/risk_map.json`](../tests/risk_map.json), which
`tools/check_repo.py --require-complete` verifies.
