> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# Build log

Times are wall-clock IST on 2026-11-22, measured with `Get-Date` on the build machine.

## P1 · Setup (≈ 18:30–18:56, ~0.4 h)

**Built**
- uv project (Python 3.12.14 via uv, `uv.lock`), ruff (google docstrings), mypy strict, pytest config.
- `config/constants.json` registry (47 entries) with a typed read-only view in `app/config.py`.
- `data/sources.json` (19 sources), `data/stations.json` (Anand Vihar DPCC + one unmapped locality),
  `data/demo.json` (simulated inputs only, no outputs).
- `app/models.py` strict Pydantic records (decimals as strings, aware datetimes).
- `app/adapters/archive.py` CSV contract loader; NAQI eligibility guard.
- `tools/check_repo.py` (docstrings, JSDoc, source IDs, risk map, work markers).
- Makefile (`bootstrap`, `check`, `demo`, `bench`, `live-smoke`), `.env.example`, MIT licence.

**Tests:** `pytest` 22 passed, 0 failed, 0 skipped. `python tools/check_archive.py` exit 0.
`ruff check`, `ruff format --check`, `mypy --strict app` clean. `check_repo.py` 0 problems.

**Open issues**
- The kit ships the spec as `Hawa-Saathi-v2.md`; copied verbatim to `docs/history/ORIGINAL_SPEC.md`. It has no v2.1
  override banner; the build prompt wins where they differ (e.g. `car_bsvi_diesel_pm`, model ID).
- Kit `tools/check_archive.py` prints the 08:00 vs 14:00 errand line but does not verify the
  12:00 best-window ranking (25.5). Left unmodified as a kit file; the ranking oracle lives in C05.
- Python 3.12 on Windows has no IANA zone database, so `tzdata` is a runtime dependency.
- Station coordinates in `data/stations.json` are a build-time reference, not yet compared with
  the OpenAQ record (no `OPENAQ_API_KEY` on this machine).
- Coverage gates for `app/calculators` and `app/safety` have no modules yet (P2/P3).

## P2 · Safety gate (18:56–19:11, ~0.25 h)

**Built**
- `data/safety.json`: phrase tables (EN, HI, transliterated), token windows, structured questions,
  five help templates (EN+HI, `{india_help}` slot), review status, 41 shared test vectors.
- `app/safety/gate.py` (`assess_safety`, `help_lines`, `blocks_planning`) and the identical
  browser mirror `web/src/safety.ts` (`assessSafety`, `helpLines`, `safetyQuestion`).
- `web/` npm project skeleton (React 18.3.1, Vite 8.3.8, Vitest 5.1.1, TypeScript 6.0.3, ESLint 9).

**Tests:** pytest 83 passed / 0 failed / 0 skipped (61 safety). Vitest `safety.test.ts` 43 passed.
`check_repo.py` 0 problems.

**Open issues**
- "Model and ranking spies = 0 on danger" needs the planner (P3) and AI tasks (P4); those spy tests
  are written with the modules they observe.
- The urgent adult-breathlessness and medicine templates are build drafts (EN+HI), marked
  "clinical and language review pending"; the other three are verbatim from the brief.
- Hinglish "band" also means "switched off"; "chulha band hai" routes to emergency (conservative
  false positive, accepted).

## P3 · Calculators and planner (resumed after a usage pause; ends 19:40)

**Built**
- `app/calculators/__init__.py`: `render_slot` / `render_range_slot` / `text_slot` (only place
  that rounds, ROUND_HALF_UP from registry precision), direction semantics, unknown receipts.
- `exposure.py`: `contact`, `compare_contact`, `rank_windows` (15-min search, missing-hour
  exclusion, fixed-event exclusion, earliest tie-break, neutral result when nothing is lower).
- `emissions.py`: `trip_delta` (dedupe, interval detour subtraction, car-still-ran, unmatched
  factor → km + grams unknown), `meal_delta` (stove stacking, sensitivity endpoints),
  `retime_delta` (same walk = known zero; vehicle retime = same direct exhaust).
- `indoor.py`: `size_room`. `app/adapters/orders.py` + `data/orders.json` (needed by the
  planner's legal step; its D03/R27 tests come in P5).
- `app/planner.py`: `build_plan` precedence chain, `rebuild`, `pin_event`, station matching,
  demo request, replay plan.
- Registry additions: `earth_radius_km` (design approximation), `round_distance`.

**Tests:** pytest 137 passed / 0 failed / 0 skipped. Coverage: calculators 94 %, safety 92 %
(gates ≥ 80 % pass). `make check` green; `check_repo` 0 problems.

**Open issues**
- A "Severe day" has no separately sourced advisory in this data; R12 is enforced on Stage III
  days (strenuous outdoor activity is never ranked while a GRAP stage is active or unverified).

## P4 · GenAI (ends 19:53)

**Built**
- `app/llm/port.py`: provider port with Anthropic Messages (`output_config.format` json_schema,
  `anthropic-version: 2023-06-01`, no beta header, no tools) and xAI chat completions
  (`response_format` strict json_schema); one attempt, 5 s deadline, no retry; disabled provider
  until `ENABLE_PAID_AI=true` and a key exist. System prompt = base verbatim + newline + suffix.
- `app/llm/validate.py`: portable schema-subset validator, semantic validators for all four tasks,
  `message` validator (length, digits in every script via Unicode `Nd`, links, placeholders,
  script, deny-list).
- `app/llm/tasks.py`: `AIService` (safety gate → deterministic prep → consent → daily cap →
  HMAC cache with TTL/LRU/single-flight/reset generations → provider → validate → render),
  local redaction for task (a), template fallbacks, fixed-FAQ bypass, school abstention.
- `app/retrieval/index.py`: keyword retrieval with reviewed synonyms, filters, top 3, abstain.
- `data/passages.json` (6 original summaries, EN + HI draft), `data/copy.json` clause bank (EN +
  HI draft), `tests/fixtures/model.json` (simulated envelopes, labelled simulated).

**Tests:** pytest 209 passed / 0 failed / 0 skipped. Vitest 45 passed (two new shared safety
vectors). Coverage: llm/port 84 %, llm/tasks 93 %, llm/validate 82 %, retrieval 89 %.

**Deviations / open issues**
- Kit `contracts/explain.schema.json` and `notice.schema.json` had no `message` field; §8.6 of
  the build prompt has it, so `message` (type string, required) was added to both files.
- Safety gate refinement (both runtimes): a bare fuel mention with no verb ("LPG bhi, chulha
  bhi") clears once the adult has confirmed `burning_now = none`, unless the room is closed.
- Redaction treats a capitalised mid-sentence word as a possible name and refuses to send; a
  lowercase name typed in Hinglish cannot be detected, so it would be sent to the provider
  (only with explicit consent). Documented limitation.
- Required message placeholders are those of headline phrases (contact, trip, meal, room);
  zero states are carried by their clauses.
- Passages are "draft — pending review"; retrieval excludes only rejected/withdrawn passages,
  otherwise nothing could be served. The UI shows the draft label.
- **STOP point reached:** no live provider call made. No `ANTHROPIC_API_KEY` or `XAI_API_KEY` on
  this machine; model ID `claude-haiku-5-5` not yet confirmed via `GET /v1/models`. A08 not run.

## P5 · Live adapters and orders (ends 21:10)

**Built**
- `app/adapters/__init__.py`: `fetch_json` (exact host allowlist, https only, 3 s total / 1 s
  connect, one retry after 0.25 s + jitter honouring Retry-After, no redirects, JSON MIME, 1 MiB
  cap) and `TTLCache`.
- `app/adapters/cpcb.py`: `fetch_cpcb_hours` (OpenAQ location 235 verification, PM2.5 mass
  sensor selection, hourly rows with period/unit/zone checks, partial coverage, newest complete
  hour, `conflicting_sensors` without averaging, degraded states with reasons), `flatline`.
- `app/adapters/forecast.py`: `fetch_forecast` / `parse_forecast` (CAMS global via Open-Meteo,
  UTC storage, model run time unknown, `generationtime_ms` kept only as processing latency) and
  `assess_freshness` (stale, future, distance, QA flag, flatline, overlap, model gap, forecast age).
- `tools/live_smoke.py` (opt-in, never in CI). Exposure receipts now take source and evidence
  label from the hour series (archive → study-based scenario, CAMS → forecast).
- Fixtures: `tests/fixtures/forecast.json` **recorded** from a live keyless Open-Meteo call
  (recorded_at in file); `tests/fixtures/cpcb.json` **doc-derived** (OpenAQ v3 docs; the docs do
  not show the PM2.5 units string, so `µg/m³` is an assumption checked by NFKC equality);
  `tests/fixtures/orders.json` synthetic resolver records.

**Live status (real):** `python tools/live_smoke.py` at 15:38 UTC — Open-Meteo **tested OK**
(72 hours); OpenAQ **not run (missing OPENAQ_API_KEY)**; AI provider **not run** (user chose to skip
the paid call at the P4 STOP; no key on this machine).

**Tests:** 246 passed in 8.12s. `check_repo` 0 problems.

**Open issues**
- OpenAQ adapter is contract-tested only against doc-derived shapes until a key is available.

## P6 · Frontend + RWA and P7 · API controls (ends 2026-11-23 08:00)

**Built**
- `app/api/routes.py`: `/healthz`, `/v1/replay` (cache-control public), `/v1/conditions`,
  `/v1/plan` (archive + Latest with freshness gate), `/v1/sources/{id}`, `/v1/session/reset`,
  `/v1/ai/{profile,explain,ask,notice}`; strict body reader (stream-size flag, depth ≤ 8,
  lists ≤ 12, model_validate_json), sanitised errors, 409 stale revision.
- `app/api/controls.py`: pure-ASGI controls — Origin 403, JSON-only 415 (multipart rejected),
  413 on declared or streamed bodies, token-bucket rate limits (AI 6/min, other 60/min, 429 +
  Retry-After), CSP and security headers, HSTS on HTTPS, HttpOnly SameSite=Strict session cookie,
  allowlist JSON logs. `app/main.py` factory with one shared `httpx.AsyncClient` per lifespan.
- `web/`: five hash-routed screens (Ask and RWA lazy), receipts from server slots only,
  "I can't change this" on errand/commute/cooking, order card, Why and Sources drawers, room sizer,
  RWA preview + Copy, Help working offline, emergency redirect with assertive focused alert,
  build-generated service worker (shell + `/v1/replay` only), self-hosted Noto Devanagari and
  Gurmukhi (OFL text in `web/public/OFL.txt`), ESLint with `react/no-danger`.
- `web/src/fixtures/server.json` generated from the real server by
  `python tools/check_repo.py --write-fixtures` and checked for drift by `check_repo`.
- `tools/bench.py`; `docs/manual-checks.md` (all manual items honestly pending).

**Tests:** pytest 272 passed / 0 failed / 0 skipped. Vitest 56 passed (incl. jest-axe: 0 serious
or critical findings on all five screens). `tsc`, ESLint, Prettier, ruff, mypy clean.
Bundle: initial route JS 61.4 KiB gzip (budget 200 KiB); lazy chunks 1.8 KiB; fonts 141.7 KiB raw.

**Bench (in-process ASGI, n=20 per cohort):** replay p50 16.75 / p95 22.31 ms (before replay
memoisation); archive plan 16.15 / 18.23 ms; explain template 15.85 / 20.79 ms; explain model
fresh 17.49 / 22.89 ms (**mocked provider**); explain model cached 15.19 / 18.46 ms (**mocked**);
latest plan 30.88 / 38.94 ms (**mocked upstreams**).

**Open issues**
- R30 keyboard/zoom/teach-back, screen reader, Hindi and clinical review: not yet performed.
- The drive hosting the repo dropped once mid-session; no files were lost (verified by git status).

## P8 · CI and browser (ends 2026-11-23 08:23)

**Built**
- `.github/workflows/check.yml`: jobs python / web / e2e / lighthouse on push and PR,
  `permissions: contents: read`, actions pinned by commit SHA (resolved with `git ls-remote`:
  checkout v4.2.2, setup-node v4.4.0, setup-uv v6.4.3; lightweight tags). Only install/audit steps
  reach the network.
- `web/playwright.config.ts` + `web/e2e/main.spec.ts` (E01 + R31 offline return) against the
  real FastAPI server serving the built app; `web/lighthouserc.cjs` (accessibility ≥ 95).
- Fixes found by E01: (1) after a reload the server rejected revision 0 with 409 — the client now
  starts a fresh server partition once per page load (`startSession`); (2) `/v1/replay` is
  precached at service-worker install so the first offline return has it.
- Makefile: `web-check` (typecheck, ESLint, Prettier, Vitest, build, bundle gate), `e2e`,
  `lighthouse`, `fixtures`; `repo-check` now uses `--require-complete` (all 58 IDs mapped).
- Lighthouse CI is run through pinned `npx @lhci/cli@0.15.1` instead of a dependency: installing
  it added 13 high-severity advisories to the lockfile; without it `npm audit` reports 0.

**Results (local, real):** pytest 272 passed / 0 failed / 0 skipped; Vitest 56 passed; Playwright
E01 1 passed (local Chrome); Lighthouse accessibility 100, best practices 100; pip-audit: no known
vulnerabilities; npm audit: 0 vulnerabilities; coverage calculators 94 %, safety 94 %, app 91 %;
initial JS 61.5 KiB gzip. `make check` python part and `make web-check` both green.

**Open issues**
- GitHub Actions has never run (no remote); CI results are local equivalents only.
- R30 manual items (keyboard walk, 200 % zoom, teach-back, screen reader) still pending.

## P9 · Finish (ends 2026-11-23 08:45)

**Built:** `README.md` (status line, §1 clause table with function links and test IDs, Mermaid
architecture with privacy caption, setup, configuration, provenance, method and limitations,
six-parameter results, safety and accessibility, licence and credits); `docs/manual-checks.md`
(real results only); `app/llm/__init__.py` (listed in §12, was missing).

**Clean-checkout run (real):** `git clone` of commit 7322de9 into a scratch folder →
`make bootstrap` exit 0 (37 s) → `make check` exit 0 (52 s: ruff, ruff format, mypy, archive
check, pytest 272 passed, coverage gates, `check_repo --require-complete`, tsc, ESLint,
Prettier, Vitest 56 passed, build, bundle gate) → `make demo` served `/healthz` (ok 0.2.0), `/`
(the app shell) and `/v1/replay` with live calculator output: best 12:00–12:30, 119.5 → 94.0,
25.5 less; errand 0 g; trip 0.014–0.021 g; meal 7.74 g; CADR 150 m³/h.

**Demo rehearsal:** the 30-second script and the 2-minute script steps 3–11 are executed by
Playwright E01 on the real server (passed). Step 1 (Hinglish profile parse) and the AI-written
explanation in step 2 can only show the template path because no paid call was approved.

**Deployment:** cut (cut order #1). CI has never run on GitHub, so not every gate is green on CI,
which the deploy rule requires.

# Final report

1. **Commit:** the commit that adds this report; last code commit before it is 7322de9. Tree:
   101 tracked files plus `app/llm/__init__.py` (`app/`, `config/`, `contracts/`, `data/`, `docs/`,
   `tests/`, `tools/`, `web/`, root configs), matching §12 plus `tests/__init__.py`,
   `data/stations.json`, `web/src/{state,copy}.ts`, `web/src/Receipt.tsx`, `web/src/fixtures/`,
   `web/scripts/bundle-size.mjs`, `web/public/OFL.txt` and the shared `safety.test.ts`.
2. **Tests (local, real):**
   - pytest 272 passed / 0 failed / 0 skipped.
   - Vitest 56 passed / 0 / 0, with jest-axe showing 0 serious or critical findings.
   - Playwright E01 1 passed / 0 / 0.
   - `check_archive.py` exit 0.
   - Coverage: `app/calculators` 94 %, `app/safety` 94 %, all of `app` 91 %.
3. **Measurements:**
   - Audits: pip-audit found no known vulnerabilities; npm audit found 0.
   - Bundle: initial route JS 61.5 KiB gzip (budget 200 KiB), lazy chunks 1.8 KiB gzip, fonts
     141.7 KiB raw.
   - Lighthouse: accessibility 100, best practices 100.
   - Bench (n = 20 per cohort; p50 / p95 in ms):
     - replay: 1.65 / 2.20 (real, in process)
     - archive plan: 4.43 / 5.81 (real)
     - explain, template: 4.18 / 4.79 (real)
     - explain, model fresh: 4.96 / 6.13 (**mocked**)
     - explain, model cached: 4.41 / 5.07 (**mocked**)
     - latest plan: 8.17 / 9.48 (**mocked**)
4. **Live status:**
   - Open-Meteo: tested OK (72 hourly samples, 22 Nov 2026 15:38 UTC).
   - OpenAQ: not run (no `OPENAQ_API_KEY`).
   - Anthropic / xAI: not run (paid call skipped at the P4 STOP by the owner, and no key).
     The model ID `claude-haiku-5-5` is unconfirmed.
5. **Manual checks:**
   - Hindi review: pending.
   - Clinical review: pending.
   - Screen reader: pending.
   - Keyboard and 200 % zoom: an agent-run automated probe passed, but the human check is
     pending.
   - Teach-back: pending.
6. **Deployment URL:** none.
7. **Gates not green, with the fix needed:**
   - GitHub Actions has not run (no remote). Fix: push to a GitHub repository and let
     `check.yml` run.
   - A08 live canary has not run. Fix: approve spending, then set `ENABLE_PAID_AI=true` and a key,
     then `uv run python tools/live_smoke.py --paid`.
   - OpenAQ live acceptance has not run. Fix: set `OPENAQ_API_KEY`, then `make live-smoke`, then
     replace the doc-derived fixture with a recording.
   - R30 manual check, screen reader and teach-back, plus Hindi and clinical sign-off. Fix: a
     human must perform each and record it in `docs/manual-checks.md`.

## UI redesign (ends 2026-11-23 09:24)

Frontend redesigned to the brief (tokens, components, 4-step Household, Today hero + hand-built
24-hour chart, order strip, swap cards with calculation disclosures and source drawer, chat-style
Ask, notice-sheet RWA, emergency-first Help). One read-only API addition: `plan.series` and
`plan.markers` (+ registry `chart_axis_step`). Details: `docs/history/UI_CHANGES.md`.

**Results (local, real):** `make check` exit 0 — pytest 274 passed, Vitest 69 passed,
check_repo 0 problems, contrast script all pairs pass (light and dark); Playwright 7 passed (E01
+ layout at 360/768/1280, bottom nav, Help contrast, tab order); Lighthouse accessibility 100,
best practices 100; initial JS 61.5 → 72.2 KiB gzip; npm audit 0.

**Bugs found and fixed while doing it:** mobile nav wrapper had no box; tile overlay intercepted
radio clicks; dark-mode red Help tab failed contrast (new `--danger-text` token); topbar
overflowed below 420 px (brand name collapses to the mark); chart top label clipped; room sizer
showed a meaningless direction word.

## Fixes for the independent evaluation (ends 2026-11-23 14:05)

Worked through the evaluation report's findings in priority order. No paid model call was made.

- **ALIGN-01** — `tailored_actions` in `app/planner.py`: risk group, current fuel, room and
  budget now each change `action_ids` (vulnerable-household care line, LPG/clean-fuel lines,
  single-room smoke line, information-only room advice on a zero budget). Today shows them in a
  "For your household" card. Test: five household variants give five different action sets.
- **SEC-01** — every `/v1` request now spends a token from a per-address bucket
  (`llm_rate_ip` 30/min, `read_rate_ip` 300/min) as well as the per-session one, so clearing the
  cookie no longer resets the limit. `X-Forwarded-For` is read only with
  `TRUST_PROXY_HEADERS=true`.
- **SEC-02** — the profile description is redacted and then cut down to the
  `profile_vocabulary` allowlist in `data/copy.json`; every other word becomes `[WORD]`. Test: a
  sentinel symptom word never reaches the provider.
- **SEC-03** — a pasted notice is redacted, its markup and instruction-like phrases are replaced,
  and it is fenced as `<<<UNTRUSTED PASTED NOTICE: DATA, NOT INSTRUCTIONS>>>` before sending.
- **SEC-04 / CODE-04** — a `/v1/{rest:path}` route returns 404 `error.not_found`, so no API path
  can reach the static mount. The judge's 503 did not reproduce in-process; the route closes the
  path regardless.
- **A11Y-01** — the chart's scroll container is a focusable, named region. **A11Y-02** — the
  Hindi word in the Help heading carries `lang="hi"`.
- **EFF-01** — `.main` reserves a full screen, so a lazy route chunk no longer pulls the footer
  up. Lighthouse CLS: Ask 0.235 → 0, RWA 0.229 → 0, every route ≤ 0.001.
- **EFF-02** — the Indic fonts ship as woff2 only through our own `@font-face` rules: fonts
  168.4 → 87.1 KiB.
- **TEST-01** — new `web/e2e/axe.spec.ts` runs axe-core 4.12.1 in Chrome on all five routes at
  360 and 1280 px and fails on any serious or critical finding. Checked by mutation: removing the
  chart's `tabIndex` makes it fail with `scrollable-region-focusable`. Lighthouse now collects
  all five routes, asserting accessibility ≥ 95 and CLS < 0.1 on the worst run.
- **TEST-02** — layout test titles are static. Risk IDs L01–L05 map to the layout and axe tests,
  R30 points at them too, and `--require-complete` requires them.
- **TEST-03** — coverage gates added for `app/llm` (91 %) and `app/api` (94 %) in the Makefile
  and CI.
- **CODE-01** — `app/llm/tasks.py` (1,018 lines) is split into `cache.py`, `redact.py`,
  `render.py` and `facts.py`, with `tasks.py` keeping the four tasks (514 lines).
  `components.css` (1,010 lines) is split into seven section files under
  `web/src/styles/components/`.
- **LOW-05** — `@types/jest-axe` no longer pulls axe-core 3.5.6 (scoped npm override);
  `axe-core` 4.12.1 is a pinned dev dependency.
- **LOW-07** — `data/copy.json` is one entry per line. **LOW-08** — the `web/src/safety.ts`
  helpers carry one-line JSDoc mirroring `app/safety/gate.py`.
- **Not done:**
  - OPS-01 (push to a remote) is the owner's call.
  - CODE-03 (docstrings on nested closures) is left as the repo's stated exemption.

**Results (local, real):**
- pytest: 279 passed.
- Coverage: calculators 94 %, safety 94 %, llm 91 %, api 94 %.
- Vitest: 69 passed.
- check_repo `--require-complete`: 0 problems.
- Playwright: 6 passed (E01, axe gate, four layout tests).
- Lighthouse, on all five routes: accessibility 100, best practices 100, performance 94–96,
  CLS ≤ 0.001.
- npm audit: 0.
- Initial JS: 72.8 KiB gzip.
- `ruff check .` fails only on the judge's untracked `reports/` folder, which is not part of the
  repo. With it excluded, ruff is clean.

## Reference parity round (ends 2026-11-26 15:30)

- Rebuilt the reference service's better behaviours with local patterns; details, evidence and the
  parity table are in [`PARITY.md`](PARITY.md).
- Backend: `GET /v1/status`, `GET /v1/sources`, `app/conditions.py` (greeting, station hero,
  regional CAMS card that never ranks without a fresh observation), `Inputs.origin` and
  `RoomDims.evidence` (user-reported vs simulated), Karkarduma and Dwarka Sector 21 with recorded
  OpenStreetMap coordinates, text-only safety screening for Ask and the notice, notice fact choices.
- Frontend: blank onboarding, example household with "Enter my details", plain labels with exact
  provenance one tap away, confirmed exit from safety help, Sources & data page, AI status line.
- Tools: `tools/openaq_backfill.py`, `tools/import_portal.py`, `web/scripts/screenshots.mjs`.
- Deploy prep: `Dockerfile`, `render.yaml`, `PUSH.md`; `make demo` honours `DEMO_HOST`/`PORT`.
- Results: pytest 305, Vitest 82, Playwright 6, coverage calculators 94 %, safety 95 %, Lighthouse
  accessibility 100, initial JS 78.1 KiB gzip; gitleaks 8.30.1 found no leaks in 12 commits or the
  202 files to be committed. Not done: push, CI run, deploy.

## Safety and language round F1–F9 (2026-11-26)

- **F1:** `data/safety.json` (safety-2026-11-26.1) adds fire and gas-leak categories with English
  and Hindi copy citing `fire.dfs`, `gas.bpcl` and `lpg.1906`. It also covers room smoke, blue-lips
  spellings and child fast breathing in Hinglish, a transliteration `variants` map, and two-part
  phrases matched in either order. Both gates mirror it. Abstained answers carry the 112 line.
- **F2:** the emergency is session-level on the client; only "Leave safety help" → Yes ends it.
- **F3:** the safety gate runs before the rate limiter on `/v1/ai/*` and `/v1/plan`; the client
  shows 112 on 429 and 5xx.
- **F4:**
  - Every UI string goes through `useT`/`Tx`, with Hindi drafts in `web/src/hi.ts` (lazy chunk, precached by the service worker).
  - English that must stay is marked `lang="en"`.
  - Server units with a quoted order category keep the category as stated.
  - Choosing the example household no longer resets the language.
  - The A11 test renders every screen in Hindi.
- **F5:** `Event.mode` ("How do you go?"); an unknown mode is a "Not entered" receipt, never 0 g.
- **F6:** step-3 copy and a deterministic time parser whose results are suggestions only.
- **F7:** the ventilation question is hidden when nothing is burning.
- **F8:** the notice names the nearest station with its distance, and uses Today's reading rule
  (latest hour at or before this time of day). The E01 notice check now asserts the rule.
- **F9:** `--no-server-header` on every launch line.
- **Results (local, real):**
  - pytest 374 passed.
  - Coverage: calculators 94 %, safety 96 %, llm 89 %, api 93 %.
  - Vitest 136 passed.
  - Playwright 8 passed (Chrome).
  - check_repo `--require-complete`: 0 problems (93 IDs).
  - Lighthouse: accessibility 100, best practices 100, performance 92–94.
  - Initial JS 83.2 KiB gzip.
  - gitleaks 8.30.1: no leaks in 12 commits or the 210 files to be committed.
- **Not done:**
  - Clinical and native-speaker review of the new copy.
  - Push, CI run and deploy.
