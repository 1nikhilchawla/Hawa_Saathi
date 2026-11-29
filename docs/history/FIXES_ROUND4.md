> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# Round 4 fixes (27–28 Nov 2026)

The fix spec built from the v3 audit (`reports/EVALUATION_v3.md`, kept local). One ID per
commit, each with a failing test first where the change is testable. Audit IDs are used where the
audit has one (for example U-2 is `A11Y-01`); every behaviour has a risk-map ID in
[`tests/risk_map.json`](../../tests/risk_map.json), and `tools/check_repo.py --require-complete`
reports 0 problems (118 IDs, 27 of them from this round).

## Results

| ID | Status | Commit | Tests | Evidence |
|---|---|---|---|---|
| **§2 Safety** | | | | |
| SEC-01 concept matching | done | `fd62530`, `0f05cca` | 9 (`test_safety.py`, `test_hazards.py`, `safety.test.ts`, `App.test.tsx`) | one engine in `data/safety.json` read by `app/safety/gate.py` and `web/src/safety.ts`; 123 shared vectors pass in both runtimes, through the API and through `routeFor` |
| SEC-02 exclusions | done | `9300287` | 5 (`test_hazards.py`, `safety.test.ts`) | fire drills, extinguishers and stomach gas give no 112 screen; a negated exclusion does not void a rule |
| SEC-03 safety net | done | `e4f9c83` | 6 (`test_hazards.py`, `App.test.tsx`) | every abstained and clarify answer ends with the sourced "red flags → call 112" line, EN and HI |
| ALIGN-03 past mentions | done | `57ac349` | 3 (`test_hazards.py`, `test_safety.py`) | a past or resolved event gets one question ("is anything burning now?"), never silence |
| **§3 GenAI** | | | | |
| G-1 live check | done | `8770d88` | — | [`AI_LIVE_CHECK.md`](../AI_LIVE_CHECK.md): 8 of 8 allowed calls. Run 1 stopped on `max_tokens` (thinking on by default), so thinking was turned off; run 2: Interpret and Ask passed as model output, Explain (`phrase_off_focus`) and the Hindi notice (`message_script`) fell back to the template |
| G-2 API version | done | `4e604fc` | in ALIGN-04 (13 tests) | `ANTHROPIC_VERSION` setting, default `2026-10-21` |
| G-3 last provider | done | `c6f3775` | in ALIGN-04 | `GET /v1/status` → `lastProvider` (ok, http_error, timeout, validation_fallback); the UI says "AI unavailable right now" |
| G-4 badges | done | `28b824a` | in ALIGN-04 (`App.test.tsx`) | every AI-written block carries a badge |
| G-5 caps and cost | done | `809b5d6`, `fdf6c02` | in ALIGN-04 | `DAILY_LLM_CALLS` (1–100,000); about $0.00026 a call, so 300 a day is about $0.08 |
| **§4 CI** | | | | |
| C-1 workflow (`TEST-01`) | done, not yet run | `5412451` | 3 (`test_tooling.py`) | `make check` on ubuntu-latest, pinned Python 3.12.14, Node 22.18.0, uv 0.12.17, SHA-pinned actions; needs a push to run |
| C-2 badge | done | `5412451`, `8ed625e` | 1 (`test_c02_…`) | README badge with `<OWNER>/<REPO>`; PUSH.md step 6 now fills that placeholder (it used to replace a sentence the README no longer had) |
| C-3 pre-push checks | done | `480eb37` | — | gitleaks 8.30.1: no leaks in the full history and in the files a commit would include, after one reviewed false positive (`ENABLE_PAID_AI=true` read as a key) went into `.gitleaksignore`; `.env` ignored (`.gitignore:11`); pip-audit, npm audit and bandit clean |
| **§5 Alignment** | | | | |
| A-1 30 Oct direction (`ALIGN-01`) | done | `a5fd999`, `e6dbb2d` | 5 | Today and the notice say the 30 Oct direction (5–20 Nov) also stays in force and point to the signed order; nothing about its contents is invented |
| A-2 latest-order note | done | `4518a80` | 3 | Latest mode names the newest order held (17 Nov 2026) and points to CAQM |
| A-3 construction guard (`ALIGN-02`, `CODE-01`) | done | `def8574` | 3 + 1 | construction questions are answered from the dated order; `claims_blanket_construction` now guards notice and Ask output |
| **§6 UI** | | | | |
| U-1 answer first | done | `99a9b38` | 1 | the best move is the hero on Today |
| U-2 chart at 360 px (`A11Y-01`) | done | `dfc8cb4` | 3 (`DayChart.test.tsx`, `layout.spec.ts`) | chart fits its card, labels ≥ 12 px |
| U-3 header and tabs (`A11Y-02`) | done | `add1a3d`, `08fcfa9` | 2 | wordmark visible at 360 px, short "RWA" tab label with the full name for assistive tech |
| U-4 Help languages (`A11Y-03`) | done | `0647fcf` | 3 | Help shows the active language with a one-tap toggle for the other |
| U-5 first screens | done | `f8e9c45`, `a0ca0de` | 5 | Ask suggestions and an example RWA notice without consent |
| U-6 replay label (`LOW-01`) | done | `e793e12`, `86114a3`, `647d29d` | 3 | "Latest hour at this time of day on 12 Nov 2026 (12:00–13:00)" plus "How this replay works"; `REPLAY_CLOCK` pins a demo |
| **§7 Efficiency and code quality** | | | | |
| E-1 cache visibility (`EFF-01`, `LOW-05`) | done | `0c09669` | 2 | per-source cache state in the log and an `x-cache` header |
| E-2 replay request (`EFF-02`) | done | `8d93c8d`, `71d6546` | 2 | `GET /v1/replay` returns the request it was built from |
| Q-1 docstrings (`CODE-02`) | done | `a9ee913` | 1 | `check_repo.py` now checks nested functions; it found 24, all documented |
| Q-2 bandit B311 (`LOW-02`) | done | `bc0419e` | 1 | retry jitter marked `# nosec B311` with its reason; `bandit -r app`: no issues |
| Q-3 abstract hooks | done | `be8d4e2` | 1 | `_HttpProvider` is an ABC; no `NotImplementedError` left in `app/` |
| Q-4 bench table | done | `ecf9953`, `05d7c2c` | 1 | `make bench-doc` writes the README table, stamped with date, OS and Python |
| Q-5 fixture contract (`LOW-04`) | done | `520303c` | 1 | [`PARITY.md`](PARITY.md) "UI fixture contract" |
| **§8 Evidence** | | | | |
| V-1 Lighthouse user flow | done | `29cfefe` | — | [`LIGHTHOUSE.md`](../LIGHTHOUSE.md), 28 Nov 2026, Lighthouse 12.8.2 mobile: first visit 92 / 100 / 100 / 100; Today, Ask, RWA and Help snapshots 100 accessibility, best practices and SEO; see "Found this round" |
| V-2 axe EN/HI | done | `27f8c5e` | 1 Playwright | every route in Hindi, Help with English shown, the fire emergency in EN, EN + HI and HI, at 360 and 1280 px: 0 serious or critical |
| V-3 screenshots | done, no AI-on states | `12c7861` | — | 33 captures, EN and HI at 360 and 1280 px, replay clock pinned at 13:05 (since 28 Nov 2026 only the twelve README screens are kept, in WebP, in [`screenshots/`](../screenshots/)) |
| V-4 README | done | `cd42bf2` | — | status table, "Try it in 60 seconds" (each step checked in the app except Hinglish Interpret, which needs AI on), "Known limits", 28 Nov figures |
| V-5 risk map | done | every commit above | — | 118 IDs, `check_repo.py --require-complete`: 0 problems |
| **§9 Deploy** | | | | |
| Dockerfile and DEPLOY.md (`DEPLOY-01`) | done, image not built | `9dce61d` | 2 (`test_deploy01_…`, `test_deploy02_…`) | two stages, uvicorn `--no-server-header` as uid 10001, `PORT` from the environment, `HEALTHCHECK` on `/healthz`, base images pinned; the image now also copies `contracts/` (the AI validators load their schemas from it; the old image left it out). [`DEPLOY.md`](../DEPLOY.md) has the commands, env vars and post-deploy checks. Not built: the Docker daemon was not running |

Test changes that are not weakenings: the U-3 layout test now reads `innerText` (the label a
phone user sees; `textContent` also read the hidden full label), and E01 accepts a decimal
station value (before 07:00 IST the notice quotes 243.5). Both tests had not run before this
round, or failed only at certain hours.

## §2.5 acceptance set: first run against final

66 rows: the audit's safety matrix (32 + 6, with the round-4 corrections for "heater on, door
band" and "ulti aa rahi hai"), the §2.5 must-escalate and must-not-escalate lists, and three
pitfalls. Every row is also a vector in `data/safety.json`, so both runtimes run it.

| Run | Failures | What failed |
|---|---:|---|
| Old engine (baseline) | 22 of 66 | 14 emergencies missed, 4 clarify cases left clear, 4 false 112 screens |
| First run of the concept engine (SEC-01) | 5 of 66 | four false 112 screens (school fire drill twice, mock drill, which extinguisher to buy) and "pichhle saal gas leak hui thi" left clear |
| After SEC-02 | 1 of 66 | the past gas leak still clear |
| After ALIGN-03 and final (28 Nov) | **0 of 66** | **0 misses, 0 false 112 screens** |

## Gates (28 Nov 2026, local)

| Gate | Result |
|---|---|
| `make check` | passed: ruff, format, mypy --strict, `check_archive.py`, pytest **598 passed**, coverage total 92 % (calculators 94, safety 98, llm 90, api 94), `check_repo.py --require-complete` 0 problems, web build, tsc, ESLint, Prettier, Vitest **336 passed**, bundle (initial JS 88.0 KiB gzip), contrast |
| `tools/check_archive.py` | unchanged this round; still asserts the reference errand 119.5 → 105.5 µg·h/m³ at 14:00. The 12:00 best window at 94.0 is asserted by `test_calculators.py`, `test_planner.py` and E01 |
| Playwright (installed Chrome) | **11 passed**: E01, S08, no Server header, 6 layout, 2 axe |
| Audits | pip-audit clean; npm audit 0; bandit no issues; gitleaks no leaks |
| `make lighthouse` (LHCI) | not rerun this round; the user flow (V-1) replaces its claim |

## Found this round, not fixed

- **Layout shift when the example plan loads:** CLS 0.174 in the Lighthouse timespan (3 shifts).
  The first-visit page itself is stable. *Fixed in round 4b (PERF-01): 0.001.*
- **No text compression:** about 34 KiB of responses could be gzipped. *Fixed in round 4b (PERF-02).*
- **`REPLAY_CLOCK` also picks the CAMS hour.** It is a demo pin; [`DEPLOY.md`](../DEPLOY.md) says to
  leave it empty in production.
- `docs/screenshots/final/sources-hi-360.png` is 532 KB, the only tracked file over 500 KB.
  *Fixed in round 4b (HYG-01).*

## Left for you

- **Push:** [`PUSH.md`](PUSH.md) steps 1–6 (gates, secret scan, commit, create the repository,
  first CI run, badge). Nothing has been pushed and no remote was touched.
- **API key and spend cap:** set a monthly limit in the Anthropic console, put the key in the host's
  secret store, then set `ENABLE_PAID_AI=true`. More live calls are needed to fix the Explain
  (`phrase_off_focus`) and Hindi notice (`message_script`) template fallbacks and to take the
  AI-on screenshots. *Done in round 4b (AI-01, AI-02), except the AI notice capture.*
- **Deploy:** build the image once ([`DEPLOY.md`](../DEPLOY.md) step 1), deploy, then run the
  post-deploy checks; the README gets a URL only after they pass.
- **Screen-reader check:** NVDA or TalkBack over onboarding, emergency exit and Sources.
- **Reviews:** native-speaker review of the Hindi, clinical review of the emergency copy.
- **Optional:** an OpenAQ key for the live station feed.

# Round 4b (28 Nov 2026)

Same rules: one ID per commit, failing test first, no test, validator or gate weakened, no push,
the key never printed. Live calls for this round: **8 of 8** (the G-1 limit, read as this
round's budget): 6 for AI-01, 2 for AI-02.

| ID | Status | Commit | Tests | Evidence |
|---|---|---|---|---|
| AI-01 Explain and the Hindi notice live | done | `3ce256b`, `f22a2f9` | 20 in `test_ai.py` (`test_ai01_*`): a fake model that follows the instructions using only the request passes every explain focus and the notice, in English and Hindi; prompt examples pass the validator; each task sends its own output cap | [`AI_LIVE_CHECK.md`](../AI_LIVE_CHECK.md) run 3: **6 of 6 calls `mode: model`** (profile, explain EN and HI, ask, notice EN and HI). Before → after: explain `phrase_off_focus` → model, Hindi notice `message_script` → model. Causes: explain offered phrases outside the focus and never named each phrase's citations or placeholders; the notice never said Hindi means Devanagari only (GRAP, CAQM, NCR). No validator changed |
| AI-02 AI-on evidence | done, no notice capture | `35f2c25` | — | 2 real calls through the UI on a server capped at 2: Interpret returned "Fixed: pickup · Can move: errand" (README tour step 5 verified) and Ask showed "AI-written from 3 checked sources"; `ai-interpret-*` and `ai-ask-*` at 1280 and 360 px. **The AI notice was not captured: the budget ran out** |
| DEPLOY-01 Docker image in CI | done, runs after push | `048dfa9` | `test_deploy01_ci_builds_runs_and_probes_the_image_without_pushing` (+ the two §9 tests) | new `docker` job: checkout pinned by SHA, `contents: read`, no login or push; builds, runs with `PORT=8080`, then `/healthz` 200, `/v1/status` parses as JSON, `/docs` 404, no `Server` header. Not run here: no Docker daemon |
| PERF-01 CLS | done | `f7a3d62` | 2 Playwright (`perf.spec.ts`, layout-shift `PerformanceObserver`, Lighthouse's own throttling and scripted click) | the station card above the loading skeletons grew when its reading arrived (one 0.168 shift); while the plan loads only the skeletons show now, and the header line keeps its height. Test: 0.180 (failing) → **0.0016** at 412 px, 0.0003 at 1280 px. Lighthouse timespan CLS 0.174 → **0.001** |
| PERF-02 gzip | done | `5a08ccd` | `test_perf02_json_and_static_text_are_gzipped_and_every_header_is_kept` | `GZipMiddleware` inside `Controls` (floor `gzip_min_bytes` 1024 B): JS, HTML and `/v1/plan` gzipped with CSP, HSTS, `x-cache`, cookie and no-`Server` unchanged; woff2, png and small replies untouched (`.woff2` now served as `font/woff2` on Windows). Lighthouse: first visit **92 → 99**, timespan 33 of 33 performance audits passed |
| DATA-01 ranking oracles | done | `5badcbb` | `test_data01_check_archive_asserts_the_ranking_oracles` | `tools/check_archive.py` searches the windows itself and asserts best `("12:00", 94.0)` and, only after 14:00, `("14:00", 105.5)`; a changed noon reading makes it fail |
| DOC-01 30 Oct direction | done | `a101743` | `test_doc01_…`, plus the ALIGN-01/02 notice tests and the A-series Vitest check on the new wording | the signed 17 Nov order from caqm.nic.in (the edudel link had expired; SHA-256 `b1bfbe5f…c1ce`), para 5: the 30 Oct order stays in force for 5–20 Nov, restricting dust-generating demolition and outdoor construction across NCR barring exempted projects, and offices in Delhi and nearby districts to up to 50 % of staff in person. The order strip and the notice say so in English and Hindi; both sources cite the PDF by paragraph; the 30 Oct order itself is marked unread |
| HYG-01 housekeeping | done | `c97ad7c` | `test_hyg01_no_tracked_file_is_over_the_size_limit` | `.claude/` ignored (`.gitignore:25`), 0 tracked files; `git log -p -- .env.example` (5 commits): **0** key-prefix matches, no non-empty key line; `sources-hi-360.png` 532,105 → 73,599 bytes (viewport height, legible); no tracked file over 500 KiB |

Changed tests, none weakened: D03 now takes the order's check date from the data (the 17 Nov
order was re-checked on 28 Nov) and keeps its fresh-vs-stale assertions; the scoped-direction
expectations follow the new, more specific wording.

## Round 4b gates (28 Nov 2026, local)

| Gate | Result |
|---|---|
| `make check` | passed: ruff, format, mypy --strict, `check_archive.py`, pytest **623 passed**, coverage total 92 % (calculators 94, safety 98, llm 90, api 94), `check_repo.py --require-complete` 0 problems (33 round-4 IDs), web build, tsc, ESLint, Prettier, Vitest **336 passed**, bundle (initial JS 88.3 KiB gzip), contrast |
| `tools/check_archive.py` | now asserts both ranking oracles itself: best 12:00–12:30 at 94.0; only after 14:00, 14:00–14:30 at 105.5 (plus the 119.5 → 105.5 example) |
| Playwright (installed Chrome) | **13 passed**: E01, S08, no Server header, 6 layout, 2 axe, 2 CLS (0.0016 at 412 px, 0.0003 at 1280 px) |
| Safety matrix (audit 32 + 6, §2.5, pitfalls) | **66 of 66**: 0 misses, 0 false 112 screens |
| Live AI | 4 of 4 tasks `mode: model` (6 calls), plus 2 AI-on captures; 8 of 8 calls used |
| Lighthouse user flow | first visit 99 / 100 / 100 / 100; timespan CLS 0.001, 33 of 33 performance audits; snapshots 100 accessibility ([`LIGHTHOUSE.md`](../LIGHTHOUSE.md)) |
| Secrets | gitleaks 8.30.1: no leaks in 66 commits |
| Docker | job added to CI; it first runs after the push (no Docker daemon here) |

## Found in round 4b, not fixed

- `lastProvider.at` uses the AI service's clock, so with `REPLAY_CLOCK` pinned it shows the pinned
  time. `REPLAY_CLOCK` is for demos and stays empty in production ([`DEPLOY.md`](../DEPLOY.md)).
- The `edu.revoke` source (Delhi Directorate of Education circular) still links to the expired
  edudel.nic.in URL.

## Left for you after round 4b

- **Push:** [`PUSH.md`](PUSH.md) steps 1–6. The first CI run is also the first real Docker build
  (`docker` job).
- **AI notice capture:** one more live call (notice, AI on) if you want that screenshot.
- **Reviews:** native-speaker review of the Hindi, including the new 30 Oct direction line, and
  clinical review of the emergency copy.
- **Deploy and screen-reader check:** as above; the key goes into the host's secret store with a
  spend cap first.
- **Optional:** a fresh link for the `edu.revoke` circular; an OpenAQ key.
