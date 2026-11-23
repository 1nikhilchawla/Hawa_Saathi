# Hawa Saathi

**Status:** runs locally only (no public deployment) · AI tasks tested with mocked providers;
live mode **template only** (no paid model call made, no provider key on the build machine) ·
emergency copy and Hindi text: **clinical and native-language review pending**.

Hawa Saathi helps a caregiver in Anand Vihar, Delhi plan a day around smog. They pin what
cannot move (a 15:30 school pickup), describe what can, and get a cleaner window for the flexible
errand from real archived station data. Two separate receipts show "Air you breathe" and
"Pollution you release". It also offers a free indoor step, a purifier room sizer, commute and
cooking swaps, myth answers from a vetted corpus and a public RWA notice. If anyone reports
indoor combustion or a red-flag symptom, every card is replaced by emergency help and the
number to call.

## Screens

| Today: plan hero and 24-hour chart | Help (360 px) | Household, step 1 (768 px) |
|---|---|---|
| ![Today with the plan hero, two receipts and the hourly chart](docs/screenshots/after/today-1280.png) | ![Help with the red emergency hero and white call button](docs/screenshots/after/help-360.png) | ![Household step 1 with safety tiles](docs/screenshots/after/profile-768.png) |

All five routes at 360, 768 and 1280 px are in [`docs/screenshots/after/`](docs/screenshots/after/)
(before: [`docs/screenshots/before/`](docs/screenshots/before/)); design notes in
[`docs/UI_CHANGES.md`](docs/UI_CHANGES.md).

## 1. Problem and audience

Delhi families in winter smog have fixed obligations and very little money or room to change.
Generic advice ("stay indoors", "buy a purifier") ignores a fixed pickup, a one-room home, a
chulha, or a heater that can poison a closed room. Hawa Saathi is for the adult who manages one
household's day, and for the resident-welfare-association (RWA) secretary who writes the society
notice. GenAI handles the language. Code owns every number, date, source and safety decision.

## 2. Features mapped to the problem statement

| Clause | Feature (code) | Demo moment | Tests |
|---|---|---|---|
| GenAI-powered | Four tasks in [`app/llm/tasks.py`](app/llm/tasks.py) (`AIService.profile/explain/ask/notice`), with cache, redaction, rendering and deterministic facts in `app/llm/{cache,redact,render,facts}.py`; validators in [`app/llm/validate.py`](app/llm/validate.py), provider port [`app/llm/port.py`](app/llm/port.py), template fallback | Hinglish sentence → typed proposal; explanation `message` with locked numbers | A01–A05, A10 |
| Families and communities | Adult-managed profile ([`web/src/Profile.tsx`](web/src/Profile.tsx)); RWA notice from public facts (`public_facts` in [`facts.py`](app/llm/facts.py), [`web/src/Rwa.tsx`](web/src/Rwa.tsx)) | Notice shows public facts only | A04, A09, R28 |
| Severe winter smog | Archive loader [`app/adapters/archive.py`](app/adapters/archive.py); order resolver [`app/adapters/orders.py`](app/adapters/orders.py) | "Archived observation · 12 Nov 2026 · Anand Vihar, Delhi - DPCC" + Stage III order card | D01, D03, R27 |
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
`live-smoke` (plus `e2e`, `lighthouse`, `fixtures`).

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
  forecast, user-reported, study-based scenario and simulated (the demo household inputs).

## 8. Testing and the six judging parameters

`make check` runs every functional gate offline. These are the latest real local results
(23 Nov 2026, after the fixes for the independent evaluation):

| Parameter | What runs | Latest result |
|---|---|---|
| Code quality | ruff, ruff format, mypy --strict, tsc, ESLint (`react/no-danger`), Prettier, `check_repo.py` (docstrings, JSDoc, source IDs, risk map, no work markers, UI fixtures in sync) | all clean |
| Security | pip-audit, npm audit, size/origin/MIME/rate/injection/privacy tests, header assertions; rate limits per session and per client address (a dropped cookie cannot reset them), unknown `/v1` paths return 404 | pip-audit: no known vulnerabilities; npm audit: 0 |
| Efficiency | zero-model-call and cache-hit tests, cache TTL/reset tests, bundle gate, `tools/bench.py` | initial JS 72.8 KiB gzip (budget 200); fonts 87.1 KiB woff2 only (was 168.4 KiB); Lighthouse CLS ≤ 0.001 on every route (Ask and RWA were 0.235 and 0.229); timings below |
| Testing | pytest + Hypothesis, coverage gates (calculators, safety, llm, api), Vitest + RTL + jest-axe, Playwright E01 + layout + real-browser axe, `check_archive.py` | pytest 279 passed; Vitest 69 passed; Playwright 6 passed; coverage calculators 94 %, safety 94 %, llm 91 %, api 94 % |
| Accessibility | jest-axe in jsdom, axe-core 4.12.1 in Chrome via Playwright (5 routes at 360 and 1280 px), contrast script, Lighthouse ≥ 95 on all 5 routes, manual notes | axe 0 serious/critical in jsdom and in Chrome; all token pairs pass; Lighthouse accessibility 100 on every route; manual checks pending |
| Problem alignment | §2 table; E01 walks every clause; risk group, fuel, room and budget each change the plan's tailored actions | E01 passed; five household variants give five different action sets |

Timings come from `python tools/bench.py`: in-process ASGI, n = 20 per cohort. Cohorts that
would reach the network are mocked.

| Cohort | Label | p50 ms | p95 ms |
|---|---|---:|---:|
| replay GET /v1/replay | real (in-process) | 1.65 | 2.20 |
| archive plan, fresh | real (in-process) | 4.43 | 5.81 |
| explain, template | real (in-process) | 4.18 | 4.79 |
| explain, model fresh | mocked provider | 4.96 | 6.13 |
| explain, model cached | mocked provider | 4.41 | 5.07 |
| latest plan | mocked upstreams | 8.17 | 9.48 |

CI (`.github/workflows/check.yml`) defines the same jobs with SHA-pinned actions. It has not run
yet because the repository has no remote.

## 9. Safety and accessibility

- **Safety gate:** [`app/safety/gate.py`](app/safety/gate.py), mirrored in
  [`web/src/safety.ts`](web/src/safety.ts). It runs first on both client and server, and both
  runtimes share `data/safety.json` with its 43 test vectors (English, Hindi and transliterated).
- **Emergency help:**
  - Fumes and indoor combustion get fresh air, call 112 from outside, and stay out.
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
