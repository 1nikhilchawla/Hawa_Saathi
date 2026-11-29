# Hawa Saathi

**LIVE_URL:** <https://hawa-saathi.antideploy.app>

**VIDEO_URL:** [Demo video (3:44)](https://drive.google.com/file/d/1GrdpUBiRRp5ARue6zK0OEezEddtGIHnh/view?usp=sharing) on Google Drive (anyone with the link can view)

| | |
|---|---|
| **Live app** | LIVE_URL above, on Antideploy, built from the [`Dockerfile`](Dockerfile), build 0.2.1 with AI on (see the AI row; at most 300 provider calls a day). Checked on 28 Nov 2026: the recorded-day flow (example household → 12:00–12:30) and the emergency flow (help first, **Not sure** keeps it on); after the 29 Nov 2026 redeploy: `/healthz` (`build 0.2.1`), `/v1/status` and the security headers. How it was deployed: [`docs/DEPLOY.md`](docs/DEPLOY.md). [`render.yaml`](render.yaml) still describes a Render deploy. |
| **Repository** | [github.com/1nikhilchawla/Hawa_Saathi](https://github.com/1nikhilchawla/Hawa_Saathi) |
| **Demo video** | VIDEO_URL above (3:44): a 20 s motion-graphics intro, then the app recorded live on localhost with every input typed on screen. The MP4 is shared on Google Drive; it and its captions and chapter list are not kept in Git, so the repository stays under its size limit. QA: [`video/CHECKLIST.md`](video/CHECKLIST.md). |
| **CI** | [![check](https://github.com/1nikhilchawla/Hawa_Saathi/actions/workflows/check.yml/badge.svg)](https://github.com/1nikhilchawla/Hawa_Saathi/actions/workflows/check.yml) [`.github/workflows/check.yml`](.github/workflows/check.yml) runs `make check` (plus Playwright and Lighthouse) on Ubuntu on every push. Its first run starts with the first push; the badge shows the real result. |
| **Data** | Recorded CPCB/DPCC station readings for Anand Vihar on **12 Nov 2026** (23 of 24 hours; 11:00–12:00 missing, kept as a gap). **Live station feed not connected** (no OpenAQ key). The CAMS regional model is fetched live without a key and shown only as a labelled estimate; it never ranks times without a fresh station reading. |
| **AI** | **On at LIVE_URL; off by default in the code (answers then use checked templates).** On LIVE_URL, checked 29 Nov 2026 with `GET /v1/status`: AI is on (`providerEnabled: true`, `mode: model`, `claude-haiku-5-5`, `DAILY_LLM_CALLS=300`). Two live calls that day, both validated (`lastProvider.outcome: ok`): Interpret turned "School ki chhutti fixed hai, samaan baad mein" into "Fixed: pickup · Can move: errand" under the badge **AI suggestion — confirm**, and Ask answered "Do houseplants clean smoke from a room?" under **AI-written from 3 checked sources**. Paid calls need a key, `ENABLE_PAID_AI` set to `true` and a daily cap (`DAILY_LLM_CALLS`). The author's local live check (16 calls in total, [`docs/AI_LIVE_CHECK.md`](docs/AI_LIVE_CHECK.md)): on 28 Nov 2026 Interpret, Ask, Explain (English and Hindi) and the RWA notice (English and Hindi) all returned model output that passed the server's validators. AI-on screens: [Interpret](docs/screenshots/ai-interpret-1280.webp), [Ask](docs/screenshots/ai-ask-1280.webp). `GET /v1/status` reports the mode and the last provider outcome. |
| **Reviews pending** | Emergency copy (clinical) and Hindi text (native speaker). |

```powershell
uv sync --frozen --all-groups; cd web; npm ci; cd ..
make check          # lint, types, pytest, coverage gates, repo check, Vitest, bundle and contrast
make e2e            # Playwright: journey, layout, real-browser axe in English and Hindi
make lighthouse     # accessibility ≥ 95 on every route
make demo           # http://127.0.0.1:8000
make lighthouse-flow  # with the app running: Lighthouse user flow → docs/LIGHTHOUSE.md
```

## Try it in 60 seconds

Run `make demo` and open `http://127.0.0.1:8000/#/profile`.

1. **Example household → best move.** Choose "Try an example household". Today leads with
   "Move the errand to 12:00–12:30": 25.5 µg·h/m³ less outdoor contact (119.5 → 94.0), and the
   missing 11:00–12:00 hour is shown as a gap, not compared.
2. **Dwarka → honest "no station data".** On Household choose "Enter my details", pick Dwarka
   Sector 21 and build the plan. Today says "No station data for this locality yet": the
   nearest station with data is 26.2 km away, so no time is ranked, and the CAMS value is
   labelled a model estimate.
3. **Ask "ghar mein aag lagi hai" → Help.** The safety gate answers before any AI: Help opens
   with "Get everyone out of the building now." and the 112 call button. Leaving needs "Leave
   safety help" → Yes.
4. **RWA notice in Hindi.** On RWA pick Anand Vihar, choose हिन्दी and "Draft notice". The
   notice quotes the recorded hour, the GRAP order and where to check them, all from server
   facts.
5. **Hinglish Interpret (AI on only).** On Household, "Describe your day" sends a redacted
   Hinglish sentence to the model and shows a proposal to confirm. It needs a key with
   `ENABLE_PAID_AI` set to `true` and consent ticked. Checked live on 28 Nov 2026: the example
   "School ki chhutti fixed hai, samaan baad mein" came back as "Fixed: pickup · Can move:
   errand" with "AI suggestion — confirm"
   ([`ai-interpret-1280.webp`](docs/screenshots/ai-interpret-1280.webp)). With AI off (the
   default) Interpret still finds the clock times locally and offers them on the next step, but
   makes no proposal.

## Known limits

- **Reviews pending:** no clinician has reviewed the emergency copy and no native speaker the
  Hindi.
- **One archived day:** station readings are the recorded CPCB/DPCC hours for Anand Vihar on
  12 Nov 2026, replayed by time of day. Nothing is a reading from today; the live station feed
  needs an OpenAQ key. Other localities say "no station data" rather than borrow a far station.
- **CAMS is a model:** the regional value is an estimate for the wider area, labelled as one,
  and never used to rank times.
- **AI off by default in the code:** a key, `ENABLE_PAID_AI` set to `true` and a daily cap turn it on, as on the live app. The author's local check used 16 calls. On 28 Nov 2026 all four tasks
  (Explain and the notice in English and Hindi) returned validated model output
  ([`docs/AI_LIVE_CHECK.md`](docs/AI_LIVE_CHECK.md)). There is no AI-on capture of the notice:
  the call budget ran out.
- **Deployed with AI on** at <https://hawa-saathi.antideploy.app> (at most 300 provider calls a day; set a monthly spend limit in the Anthropic console too); the manual screen-reader pass is still to do.

Hawa Saathi helps a caregiver in Delhi plan a day around smog. A first visit opens a blank
four-step household setup (or an example household, labelled as one). The family says where they
live, answers the safety question, and says what is fixed and what can move. Today then shows the
station's recorded reading, a lower-pollution window for the flexible errand, and two separate
receipts: "Air you breathe" and "Pollution you release". It also offers a free indoor step, a
purifier room sizer, commute and cooking swaps, answers from a vetted corpus and a public RWA
notice. If anyone reports indoor combustion or a red-flag symptom (on Household, in Ask, in a
pasted notice or in "Describe your day"), routine suggestions pause and Help shows what to do and
the number to call; leaving Help needs an explicit "Yes".

## Screens

| Today (example household) | Help with the exit question (360 px) | First visit: blank setup |
|---|---|---|
| ![Today with the greeting, station hero, plan and receipts](docs/screenshots/example-today-1280.webp) | ![Help with the red emergency hero, call button and the leave-help question](docs/screenshots/help-exit-question-360.webp) | ![Household step 1 with nothing selected and the example option](docs/screenshots/profile-1280.webp) |
| **Today at 360 px** | **Today in Hindi** | **Today, dark theme** |
| ![The example plan on a phone: best move, both receipts and the hourly chart](docs/screenshots/example-today-360.webp) | ![The example plan in Hindi](docs/screenshots/example-today-hi-1280.webp) | ![The example plan in the dark theme](docs/screenshots/example-today-dark-1280.webp) |
| **A family's own household (360 px)** | **Ask in Hindi (360 px)** | **RWA notice** |
| ![Today for a Karkarduma household entered through the blank setup](docs/screenshots/user-today-360.webp) | ![Ask in Hindi with its suggested questions](docs/screenshots/ask-hi-360.webp) | ![The RWA notice form and an example notice](docs/screenshots/rwa-1280.webp) |
| **Interpret with AI on** | **Ask with AI on** | **Data sources** |
| ![Describe your day: the AI suggestion waiting for confirmation](docs/screenshots/ai-interpret-1280.webp) | ![An Ask answer written by the model from three checked sources, with its badge](docs/screenshots/ai-ask-1280.webp) | ![Data sources: the station file, its hashes and the missing hour](docs/screenshots/sources-1280.webp) |

Twelve screens in WebP, captured with the replay clock pinned at 13:05 by
[`web/scripts/screenshots.mjs`](web/scripts/screenshots.mjs). The two AI-on screens come from the
live check in [`docs/AI_LIVE_CHECK.md`](docs/AI_LIVE_CHECK.md). Only these twelve are committed,
to keep the repository small. The parity work is described in [`docs/PARITY.md`](docs/PARITY.md).

## 1. Problem and audience

Delhi families in winter smog have fixed obligations and very little money or room to change.
Generic advice ("stay indoors", "buy a purifier") ignores a fixed pickup, a one-room home, a
chulha, or a heater that can poison a closed room. Hawa Saathi is for the adult who manages one
household's day, and for the resident-welfare-association (RWA) secretary who writes the society
notice. GenAI handles the language. Code owns every number, date, source and safety decision.

## 2. Features mapped to the problem statement

| Clause | Feature (code) | Demo moment | Tests |
|---|---|---|---|
| GenAI-powered | Four tasks on `AIService` in [`app/llm/tasks.py`](app/llm/tasks.py) (`profile`), [`ask.py`](app/llm/ask.py), [`explain.py`](app/llm/explain.py) and [`notice.py`](app/llm/notice.py), sharing the safety screen, consent, cache and provider call in [`core.py`](app/llm/core.py), with cache, redaction, rendering and deterministic facts in `app/llm/{cache,redact,render,facts}.py`; validators in [`app/llm/validate.py`](app/llm/validate.py), provider port [`app/llm/port.py`](app/llm/port.py), template fallback | Hinglish sentence → typed proposal; explanation `message` with locked numbers | A01–A05, A10 |
| Families and communities | Adult-managed profile ([`web/src/Profile.tsx`](web/src/Profile.tsx)); RWA notice from public facts (`public_facts` in [`facts.py`](app/llm/facts.py), [`web/src/Rwa.tsx`](web/src/Rwa.tsx)) | Notice shows public facts only | A04, A09, R28 |
| Severe winter smog | Archive loader [`app/adapters/archive.py`](app/adapters/archive.py); order resolver [`app/adapters/orders.py`](app/adapters/orders.py) | Station hero "PM2.5 at the station · Showing recorded readings from 12 Nov 2026 · live station feed not connected" + Stage III order card | D01, D03, R27 |
| Low-emission routine | `trip_delta`, `meal_delta`, `retime_delta` in [`app/calculators/emissions.py`](app/calculators/emissions.py) | 0.014–0.021 g car leg → "car still went" 0 g; 7.74 g cooking | C02, C03, R22, R34 |
| Indoor air hacks | Free source-control step (planner); `size_room` in [`app/calculators/indoor.py`](app/calculators/indoor.py) | 4 × 3 × 2.5 m room → 150 m³/h smoke CADR | C04, R21 |
| Sustainable alternatives | Commute and cooking cards ([`web/src/Today.tsx`](web/src/Today.tsx)) | Side-by-side receipts | C02, C03 |
| Location + lifestyle | `match_station`, `pin_event`, `rebuild` in [`app/planner.py`](app/planner.py) | Pinned 15:30 pickup survives every replan | R03, R20, R33, A01 |
| Explains direct impact | `compare_contact`, `rank_windows` in [`app/calculators/exposure.py`](app/calculators/exposure.py); `render_slot` in [`app/calculators/__init__.py`](app/calculators/__init__.py) | Best window 25.5 µg·h/m³ less; moving the same walk 0 g | C01, C05, R25, E01 |

Every test ID maps to collected tests in [`tests/risk_map.json`](tests/risk_map.json), which
`tools/check_repo.py --require-complete` verifies.

## 3. Architecture

```mermaid
flowchart TD
  A["Household or RWA"] --> B{"Local and server safety check"}
  B -->|Danger| C["Offline help and 112"]
  B -->|Clear| D["Resolve station, order and constraints"]
  D --> E["Rank windows, calculate receipts, lock slots"]
  D --> F["Retrieve dated passages or public facts"]
  E --> G{"Language task needed and consented?"}
  F --> G
  G -->|Yes| H["Schema-constrained model"]
  G -->|No or unavailable| I["Local template"]
  H --> J{"Validate clauses, citations, message"}
  J -->|Valid| K["Render with server-filled numbers"]
  J -->|Invalid| I
  I --> K
```

*Privacy:* household state lives only in browser memory and is gone on reload or reset. The
server keeps no profile. A provider sees only consented text that has been redacted and then cut
down to an allowlist of household-planning words in `data/copy.json` (task a; any other word
becomes `[WORD]`), or IDs and abstract states (tasks b–d). It never sees names, phone numbers,
routes, symptoms or children's data. A pasted notice in Ask is redacted, stripped of markup and
instruction-like phrases, and fenced as data before it is sent.
The service worker caches only the public shell, `/v1/replay` and Help.

Backend: FastAPI + Pydantic v2 (strict, `extra="forbid"`), one `httpx.AsyncClient` per lifespan,
one Uvicorn worker. Frontend: React + TypeScript (strict, `noUncheckedIndexedAccess`) built by
Vite and served from the same origin.

## 4. Setup

Needs Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 22 with npm, and GNU make (on
Windows, `mingw32-make` works).

```sh
cp .env.example .env
make bootstrap
make check
make demo
```

Then open `http://127.0.0.1:8000/#/profile`. Targets: `bootstrap`, `check`, `demo`, `bench`,
`live-smoke` (plus `e2e`, `lighthouse`, `lighthouse-flow`, `bench-doc`, `fixtures`).

## 5. Configuration

| Variable | Meaning |
|---|---|
| `LLM_PROVIDER` | `anthropic` (default) or `xai` |
| `MODEL_ID` | default `claude-haiku-5-5`; alternate `grok-4.3`. Not yet confirmed via `GET /v1/models` (no key) |
| `ANTHROPIC_API_KEY`, `XAI_API_KEY` | server-side only |
| `OPENAQ_API_KEY` | live CPCB-via-OpenAQ hours (Latest mode) |
| `ENABLE_PAID_AI` | `false` by default; providers stay disabled until it is `true` and a key exists |
| `SESSION_HMAC_KEY` | private cache partition key; production refuses to start with the example value or < 32 chars |
| `ALLOWED_ORIGIN` | exact dev origin for CORS and the Origin check; empty in production |
| `APP_ENV`, `PUBLIC_HTTPS` | `production` enables fail-fast checks; `PUBLIC_HTTPS=true` adds HSTS and Secure cookies |
| `ANTHROPIC_VERSION` | Messages API version, default `2026-10-21` (it rejects `temperature`/`top_p`/`top_k`, which are never sent) |
| `REPLAY_CLOCK` | optional `HH:MM` (India time), off by default. Pins the time of day the recorded-day replay uses, so the station hero and the notice quote a fixed hour. The release screenshots are taken with `REPLAY_CLOCK=13:05` (the 12:00–13:00 hour); without it, the hour follows the real clock |
| `DAILY_LLM_CALLS` | provider calls per day for the whole server (1–100,000); empty keeps `daily_llm_calls` (40) from `config/constants.json`; `render.yaml` sets 300 for a hosted demo. The per-session limit stays 6 per minute |

**What AI wording costs.** Claude Haiku 5.5 is listed at $0.10 per million input tokens and
$0.50 per million output tokens for prompts up to 100K tokens
([pricing page](https://platform.claude.com/docs/en/about-claude/pricing)). The live check
([`docs/AI_LIVE_CHECK.md`](docs/AI_LIVE_CHECK.md)) measured at most 1,237 input and 270 output
tokens per call, which comes to about $0.00026 a call. At the 384-token output cap the worst case
is about $0.00032 a call, so 300 calls a day cost about $0.08 to $0.10. With no key, or with
`ENABLE_PAID_AI=false`, nothing is sent and every answer comes from the checked templates, exactly
as before.

## 6. Data provenance

- **Archived observation** `obs.av.nov`: hourly PM2.5 at "Anand Vihar, Delhi - DPCC" for
  12 Nov 2026. Monitoring by CPCB/DPCC; file distributed by EnviroCatalysts (India Air Quality
  Portal, https://airquality.aqmsat.com/downloads), retrieved 22 Nov 2026.
- **Time:** hour-ending labels in IST, converted to half-open intervals `[end − 1 h, end)`.
- **Hashes:** raw `748c823e…1c4f`, extract `cc5c5ca7…734f` (full values in
  [`data/provenance.json`](data/provenance.json)).
- **Gap:** 24 slots and 23 values. 11:00–12:00 is empty, so it is never interpolated or
  zero-filled.
- **Verify:** run `python tools/check_archive.py`. The raw export keeps the publisher's credit,
  and its rights are separate from the code licence.
- **Orders:** CAQM invoked GRAP Stage III on 6 Nov 2026 (city AQI 382, "Very Poor") and revoked it
  on 17 Nov 2026 (AQI 204); the 30 Oct direction is kept as a scoped rule. Contents come from the
  kit specification, and the signed PDFs were not re-read by the build
  ([`data/orders.json`](data/orders.json)).
- **Live (Latest mode):**
  - CPCB via OpenAQ v3. Contract tests use doc-derived shapes ([`tests/fixtures/cpcb.json`](tests/fixtures/cpcb.json)).
  - CAMS global via Open-Meteo, a regional model at about 45 km. The fixture is a real recorded
    response ([`tests/fixtures/forecast.json`](tests/fixtures/forecast.json)).
  - Every source is listed in [`data/sources.json`](data/sources.json), and every number used
    lives in [`config/constants.json`](config/constants.json).

## 7. Impact method and limitations

- **Air you breathe:** Σ concentration × overlap minutes ÷ 60, in µg·h/m³. It is outdoor,
  station-based concentration-time for the same adult, route and duration. It is **not** inhaled
  dose, daily exposure or a health benefit. A window touching the missing hour is *unknown*.
  Search: 30-minute windows in 15-minute steps inside the allowed span. Ties go to the earliest
  window. A result no lower than the baseline gives "no clear comparison".
- **Pollution you release, car:** factor 0.00344 g PM2.5/vehicle-km (CAQM inventory framework,
  Apr 2025, table 4.1, BS-VI diesel car, exhaust only) × (cancelled − detour km). Uses
  conservative interval subtraction. A car that still ran gives 0 g. An unmatched vehicle shows
  vehicle-km with "grams unknown".
- **Pollution you release, cooking:** in-use PM2.5 per kg fuel (Islam et al. 2021 §3.2–3.3:
  traditional solid fuel 8.1 ± 4.4, LPG 1.8 ± 2.4 g/kg). Every fuel burned is summed in both
  meals. The sensitivity range is mean ± 1 SD clipped at 0, which is not a confidence interval.
  Personal exposure stays unknown.
- **Room sizer:** volume × 5 h⁻¹ (an illustrative smoke-CADR target from the US EPA guide). It
  gives no reduction percentage, no CO protection and no purchase requirement.
- **States:** a known zero renders "0" with its unit. "Same direct exhaust", "estimate
  unavailable" and "action unconfirmed" are distinct unknown states, and a missing input is never
  shown as zero.
- **Evidence:** every datum carries exactly one evidence label. These are archived observation,
  forecast, user-reported, study-based scenario and simulated (the example household inputs).
  The screen shows plain words (one state chip and one source pill per receipt: "Estimate",
  "No change", "CPCB/DPCC station · 12 Nov 2026", "Example", "Your entry"); the exact label,
  source ID and file hash are one tap away in "How we calculated this" and the source drawer.

## 8. Testing and the six judging parameters

`make check` runs every functional gate offline. These are the latest real local results
(28 Nov 2026, after the round-4 fixes in [`docs/FIXES_ROUND4.md`](docs/FIXES_ROUND4.md)):

| Parameter | What runs | Latest result |
|---|---|---|
| Code quality | ruff, ruff format, mypy --strict, tsc, ESLint (`react/no-danger`), Prettier, `check_repo.py` (docstrings including nested functions, JSDoc, functions ≤ 60 lines and React components ≤ 250, source IDs, a complete risk map, no work markers, UI fixtures in sync, README counts and links) | all clean |
| Security | pip-audit, npm audit, bandit, size/origin/MIME/rate/injection/privacy tests, header assertions, no `Server` header, HSTS behind HTTPS, `/v1/status` returns names only (no key), hazards in a pasted notice screened, safety gate before the rate limiter (an emergency is never answered with 429), secret pattern scan of tree and history | pip-audit: no known vulnerabilities; npm audit: 0; bandit: no issues; gitleaks 8.30.1: no leaks in the full history or in the files to be committed (one reviewed false positive in `.gitleaksignore`) |
| Efficiency | zero-model-call and cache-hit tests, cache TTL/reset tests, daily AI call cap, bundle gate, `tools/bench.py` | initial JS 88.0 KiB gzip (budget 200); lazy chunks 21.2 KiB across 6 chunks, including the Hindi dictionary (fetched only when Hindi is chosen); fonts 87.1 KiB woff2; Lighthouse user flow: first-visit performance 99 (92 before gzip); loading the example plan: CLS 0.001 (was 0.174) and every performance audit passed ([`docs/LIGHTHOUSE.md`](docs/LIGHTHOUSE.md)); JSON, HTML, JS and CSS over 1 KiB are gzipped; timings below |
| Testing | pytest + Hypothesis, coverage gates (calculators, safety, llm, api), Vitest + RTL + jest-axe, Playwright E01 + layout + real-browser axe, `check_archive.py` | every pytest and Vitest test passes in `make check`; Playwright (including CLS < 0.1 while the example plan loads) runs in `make e2e` and CI; counts in the generated block below; coverage total 92 %, calculators 94 %, safety 98 %, llm 90 %, api 94 % |
| Accessibility | jest-axe in jsdom, axe-core 4.12.1 in Chrome via Playwright (every route in English and in Hindi, Help in both language states, the fire emergency in English, English + Hindi and Hindi, at 320, 360 and 1280 px), a 320 px header check (wordmark, EN/हिं and Get help as 44 px targets, no sideways scroll), contrast script, Lighthouse user flow | axe 0 serious/critical in jsdom and in Chrome; Lighthouse accessibility 100 on the first visit and on Today, Ask, RWA and Help with the example plan loaded; A11 renders every screen in Hindi and finds no English outside `lang="en"`; manual screen-reader check pending |
| Problem alignment | §2 table; E01 walks onboarding → example household → every receipt → notice → hazard in Ask → emergency → confirmed exit → offline return | E01 passed; a family's own entries are labelled "Your entry" and change the receipts |

Test counts (generated; `make check` fails when they drift from the suites):

<!-- stats:start (written by `make readme-stats`; do not edit by hand) -->
Counted on 2026-11-29 by `make readme-stats`: **pytest 636** collected, **Vitest 336** run,
**Playwright 15** listed; the risk map in [`tests/risk_map.json`](tests/risk_map.json) holds **135 IDs**.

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

CI (`.github/workflows/check.yml`) defines the same jobs with SHA-pinned actions. Its first run
starts with the first push to GitHub; the badge at the top shows the result.

## 9. Safety and accessibility

- **Safety gate:** [`app/safety/gate.py`](app/safety/gate.py), mirrored in
  [`web/src/safety.ts`](web/src/safety.ts). It runs first on both client and server, and both
  runtimes share `data/safety.json` with its 123 test vectors (English, Hindi and
  transliterated, including spelling variants, either word order, negations and past events).
- **Emergency help:**
  - Fumes and indoor combustion get fresh air, call 112 from outside, and stay out.
  - Fire or a home filling with smoke: get everyone out and call 112 (Delhi Fire Service
    guidance). A gas leak: no flames or switches, close the regulator, open windows, go out, and
    call 1906 or 112 (Bharatgas FAQ; 1906 from a PIB release).
  - An emergency raised anywhere stays on screen until "Leave safety help" → Yes; household
    answers cannot clear it, and a rate-limited or failed request still shows 112.
  - Red-flag symptoms get "call 112 now".
  - Help works offline and with AI declined, and uses `tel:112`, never auto-dial.
  - No diagnosis, medicine or dose is ever given.
  - **Review status: clinical and language review pending.** No person has signed off.
- **What is collected:** the locality and the adult-managed flag. Everything else stays in
  browser memory. The server holds only a random HttpOnly session ID to partition its private AI
  cache, and "Reset and clear my data" erases that partition.
- **Accessibility:**
  - one `h1` per screen, landmarks and a skip link
  - a keyboard-only journey (checked by an automated probe; a human check is still pending)
  - visible focus, 44 px targets, and colour always paired with a word and an icon
  - `prefers-reduced-motion` respected, and `lang="hi"` on Hindi text
  - self-hosted Noto Sans Devanagari and Gurmukhi
  - The manual screen-reader, 200 % zoom and teach-back checks are pending
    ([`docs/manual-checks.md`](docs/manual-checks.md)).

## 10. Licence and credits

Code is MIT ([`LICENSE`](LICENSE)). Monitoring data comes from CPCB/DPCC via EnviroCatalysts and
keeps its publisher's terms. Fonts are Noto Sans Devanagari and Gurmukhi from Fontsource 5.3.0,
under the SIL Open Font License ([`web/public/OFL.txt`](web/public/OFL.txt)). The forecast data is
from Open-Meteo and the Copernicus Atmosphere Monitoring Service. Cited documents (CAQM, MoHFW,
US EPA, NHS, NHM, BIPM) belong to their publishers. Only short original summaries are included.
