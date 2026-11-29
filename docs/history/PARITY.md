> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# Reference parity (26 Nov 2026)

The reference service was treated as a black box: its pages were used like a normal visitor,
`GET /api/status` and `GET /api/conditions` were read once, and four screenshots of its public
first-visit and example flows were taken with `web/scripts/screenshots.mjs --reference` (not
committed: the repository keeps only the twelve README screens). No source,
build file or image was copied. Every behaviour below was rebuilt with local patterns (`/v1`
API, calculators, safety gate, validators, tokens, components) and has its own tests.

## Parity table

| Feature | Reference | Local before | Local after | Evidence |
|---|---|---|---|---|
| First visit | Blank "Where is your household?" step 1 of 4; nothing selected | Opened straight into a preset plan | Blank 4-step setup (Where → Safety → Your day → Events); locality "Choose a locality"; Continue locked | P09 `a first visit opens a blank step 1…`; E01; `screenshots/final/profile-360.png` |
| Safety answer | No default | "Nothing is burning" and ventilation pre-selected; radios `value="on"` | No default; every radio has an explicit `value`; Continue waits for both answers | P10 `no safety answer is pre-selected…`; components `are native, labelled controls` |
| Example household | "Try an example household"; banner "Example household — replace with yours"; "Enter my details" | Preset was the only household | Same option and banner; "Enter my details" clears every preset (blank request, `origin: user`); read-only example summary | P09 `the example household is labelled…`, `a family's own household carries only their entries…` |
| Household label | "Example household · Anand Vihar, Delhi" | none | "Example household · …" / "Your household · …" / "No household yet" in the nav | P09 tests; [`screenshots/example-today-1280.webp`](../screenshots/example-today-1280.webp) |
| Plain labels | "Recorded on…", "Estimate", "Guided wording" | "Historical replay", "Archived observation", "study-based scenario", "simulated", "Known zero", "demo household preset" | "Recorded on 12 Nov 2026", "CPCB/DPCC station · 12 Nov 2026", "Estimate", "Example", "Your entry", "No change", "Example household"; one state chip + one source pill per receipt; exact label, source ID and SHA one tap away ("How we calculated this", source drawer) | P06; `renders both receipts with one plain state chip…`; `the word "Demo" never renders…` |
| Greeting + station hero | "Good morning", station card 239 µg/m³ 08:00–09:00 IST and status line | none | Time-of-day greeting (registry hours, no name); station hero with the newest recorded hour by this time of day, source pill, and "Showing recorded readings from 12 Nov 2026 · live station feed not connected" (or "CPCB via OpenAQ · updated … ago" when live) | P02 (4 tests); `greets without a name…` |
| Regional forecast | 24 CAMS values without an OpenAQ key, `rankEligible:false` | Forecast fetched only in Latest mode, never shown | Separate card "Regional model (CAMS) · not a station reading", value + "valid HH:MM–HH:MM IST"; fetched without a key at the locality's coordinates; `rank_eligible` false unless every QA rule passes | P03, P04; `shows the regional model as its own card…` |
| Localities | Anand Vihar, Karkarduma, Dwarka Sector 21 | Anand Vihar, "Another locality" | Same three (OpenStreetMap coordinates, raw bytes + SHA kept). Karkarduma → Anand Vihar station 1.9 km away. Dwarka Sector 21 → nearest station with data 26.2 km away: "No station data for this locality yet", no other place's readings | P05 (4 tests) |
| Free-text hazards | Ask → Safety help | Ask question and "Describe your day" only, and only with household answers | Ask question, pasted notice and "Describe your day"; works before any household (text-only screening); zero provider calls | S01 (+3 tests), P08 |
| Leaving safety help | "Leave safety help" → "Is the fire out and is everyone safe outside?" Not sure (default) / Yes; its Call 112 turns green there | No exit except "Reset and clear my data"; re-selecting "Nothing is burning" silently unlocked Today | Same question and defaults; Not sure keeps help and refocuses the alert heading; Yes resumes; changing a Household hazard answer asks the same question; Call 112 stays white-on-red in every state | S02 (+2), P11, E01; `screenshots/final/help-exit-question-360.png` |
| Emergency alert | Heading "Get everyone into fresh air immediately.", assertive, focus on heading | Assertive, focus on container | Assertive; focus on the heading (the first instruction); "Routine suggestions are paused." | `S02 / R17: a burning angithi…`; components EmergencyHero test |
| Ask suggestions | plants, room cleaner, errand, cooking fuel, GRAP III, shared ride | 4 chips | 5 question chips (incl. Hinglish) + "Compare errand times" and "Shared ride saving" (open Today) | `answers before any household is set up…` |
| AI status | `/api/status {providerEnabled:false}`; "Guided wording" | Invisible | `GET /v1/status {providerEnabled, provider, model, mode, liveStation}` (names only); "AI off — answers use checked templates" in footer and Ask; "Checked answer" / "AI-written · checked" | P01 (2 tests); `says whether answers are AI-written…` |
| Community notice | Station / GRAP / no-spend checkboxes, EN/हिन्दी, "Draft notice", "Only public information…" | Fixed facts, app language | Same checkboxes (`include`), locality choice, EN/हिन्दी toggle, "Draft notice", privacy line; plain "Recorded on a past day" label | A09 `drafts from ticked public facts…` |
| Sources page | not observed as a page | Sources only in drawers | "Sources & data": every source, archive hashes, retrieval date, missing 11:00–12:00, distributor credit, locality-coordinate hashes, "Check hosted service" (live headers + AI status) | P07; `the Sources & data page lists every source…` |
| HSTS | `max-age=31536000` on HTTPS | Sent when `PUBLIC_HTTPS=true` (not on plain-HTTP localhost) | Unchanged in code; `render.yaml` sets `PUBLIC_HTTPS=true` | `test_a06_hsts_and_secure_cookie_on_https` |
| Data tools | n/a | none | `tools/openaq_backfill.py` (raw pages + SHA, gaps kept, key never written) and `tools/import_portal.py` (reproduces the shipped extract byte for byte) | T01–T06 |
| Image credit | Illustrative photo, CC BY | none | No imagery added (nothing to credit) | — |

Kept from local, which the reference does less well: the 24-hour SVG chart with the hatched
missing hour and "Show as table", receipt tiles with "How we calculated this", the cooking range
bar, the RWA preview, the Help emergency hero, light/dark themes and the CSP/nosniff/referrer/
permissions headers. All are still covered by their earlier tests (R18, R25, R30, A09, A06,
L01–L05) and visible in the README screens ([`screenshots/`](../screenshots/)).

## Safety and language round (F1–F9)

| Item | Change | Evidence |
|---|---|---|
| F1 safety lexicon | Fire and gas-leak categories with English and Hindi copy. Fire cites the Delhi Fire Service (`fire.dfs`); gas leak cites the Bharatgas safety FAQ (`gas.bpcl`) and the LPG emergency helpline 1906 (`lpg.1906`, PIB release). Room smoke, blue-lips spellings and child fast breathing in Hinglish are covered. Transliteration variants are normalised (aaag→aag, dhuaan→dhuan, swas→saans, bacha→bachcha, tezi→tez, honth→hont). Two-part phrases match in either word order within a short window. Every abstained answer and every clarify answer ends with "If anyone has chest pain, severe breathlessness, blue lips or has fainted, call 112 now" (number from the sourced `help.number` slot, English and Hindi) and a Get help link (round 4, SEC-03; before that, abstentions had no 112 line). | S03–S07 in `tests/test_hazards.py` (zero provider calls); new shared vectors run in both the Python and the TypeScript gate |
| F2 wizard cannot clear an emergency | The emergency is session-level. Household answers can only raise it; only "Leave safety help" → Yes ends it. | S08 (Vitest and Playwright) |
| F3 emergency never rate-limited | The safety gate runs before the rate limiter on `/v1/ai/*` and `/v1/plan`. A limited request in danger still gets the safety result; the client shows the 112 line on 429 and 5xx. | S09 (pytest and Vitest) |
| F4 Hindi everywhere | Every UI string has a Hindi draft (`web/src/hi.ts`). Text that must stay English (station names, publishers, the quoted order category, PM2.5) carries `lang="en"`. Choosing the example household now keeps the chosen language. | A11 renders every screen in Hindi (setup steps 1–4, Today, Ask, RWA notice, Help, Sources, both household summaries, the fire alert and the exit question) and fails on any Latin word of four or more letters outside a language mark |
| F5 travel mode | "How do you go?" (walk, cycle, auto-rickshaw, bus, car, shared ride, not sure). An unknown mode gives a "Not entered" receipt, never 0 g. | C06 (pytest and component test) |
| F6 times | Step 3 says "Add the times on the next step." A deterministic parser (15:30, 8 baje, subah 8) offers suggestions that apply only when the family picks one. | F06 |
| F7 ventilation | The ventilation question is hidden when nothing is burning indoors. | F07 |
| F8 notice station and reading rule | The notice says "nearest station, about X km away", and the notice and Today state one rule: the latest hour on record at or before the chosen time. | F08 |
| F9 server header | No `Server` header: every launch line (`make demo`, Docker, Playwright, Lighthouse) passes `--no-server-header`. | F09 (Playwright) |

Known limits: a child breathing fast routes to the urgent help result (`safety_urgent`), not to
the emergency one. The fire and gas-leak copy and all Hindi text are drafts awaiting clinical and
native-speaker review.

## Gates (26 Nov 2026, local, after F1–F9)

| Gate | Result |
|---|---|
| `make check` | passed: ruff, format, mypy --strict, `check_archive.py`, pytest **374 passed**, coverage gates, `check_repo.py --require-complete` (0 problems, 93 IDs), web build, tsc, ESLint, Prettier, Vitest **136 passed**, bundle, contrast |
| Coverage | total 91 %; calculators **94 %**, safety **96 %**, llm 89 %, api 93 % (gate 80 %) |
| jest-axe | 0 serious/critical on every screen test |
| Real-browser axe (Playwright, Chrome) | 0 serious/critical on 6 routes (incl. the example plan) at 360 and 1280 px |
| Playwright | **8 passed** (E01 journey, S08 emergency exit, F09 no Server header, 4 layout, 1 axe) |
| Lighthouse | accessibility **100**, best practices 100, performance 92–94, CLS ≤ 0.001 (5 runs; Lighthouse drops `#` routes, so it audits the first-visit page). Superseded on 28 Nov 2026 by the user flow in [`LIGHTHOUSE.md`](../LIGHTHOUSE.md), which also audits the populated routes and records CLS 0.174 while the example plan loads |
| Initial JS | **83.2 KiB** gzip (budget 200 KiB); the Hindi dictionary (13 KiB gzip) loads only when Hindi is chosen and is precached for offline use |
| Audits | pip-audit clean; npm audit 0 |
| Secrets | gitleaks 8.30.1 (`--redact`): **no leaks** in all 12 commits (`gitleaks git`) and in the 210 files a commit would include (`gitleaks dir` on a copy of `git ls-files -co --exclude-standard`); only `.env.example` present |

Benchmark: the reference reports 73 Python and 54 JS tests; local now collects 374 pytest,
136 Vitest and 8 Playwright tests.

## UI fixture contract (`web/src/fixtures/server.json`)

`server.json` is a contract, not a snapshot. It holds what the real server returns today for
the inputs the UI tests use, so a web test never runs on hand-made numbers:

- `replay`: the archived-day plan from `GET /v1/replay`;
- `pinned`: the same plan rebuilt with "not before 14:00" and the errand pinned;
- `explain`, `ask` and `notice`: the template answers of the three AI tasks with no consent
  (`DisabledProvider`), at a fixed 13:05 IST on 12 Nov 2026 so the quoted hour is the same on
  every machine; request IDs read `fixture`.

Readers: `web/src/App.test.tsx`, `web/src/components/components.test.tsx` and
`web/src/components/DayChart.test.tsx`.

`tools/check_repo.py` rebuilds the document from the server code on every run, so
`check_repo.py --require-complete` (inside `make check`) fails the moment the server's output
or copy changes and the file was not regenerated. Regenerate with `make fixtures`, then review
the diff as an API change: a moved number or a renamed field here is a change the web client
sees too.

## Production verification list (pending deploy)

Run on the HTTPS URL after PUSH.md step 7. None of these has been run yet, because nothing is
deployed.

- [ ] `GET /healthz` → `{"status":"ok","build":"0.2.1"}`
- [ ] `GET /v1/status` → `providerEnabled:false`, `mode:"template"`
- [ ] Headers on `/healthz`: Strict-Transport-Security `max-age=31536000; includeSubDomains`, CSP, nosniff, `Referrer-Policy: no-referrer`, Permissions-Policy
- [ ] `/v1/replay` best window `12:00–12:30`
- [ ] Hazard in Ask → `mode:"blocked"`, `reason:"safety_emergency"`
- [ ] Browser: blank first visit → example household plan → Get help → Leave safety help (Not sure default)
- [ ] Sources & data → "Check response headers now" shows HSTS

## Still pending

- Native-speaker review of the Hindi text and clinical review of the emergency copy.
- A manual screen-reader pass (NVDA/TalkBack) of the onboarding, exit and Sources flows.
- An OpenAQ key (live station feed; `tools/openaq_backfill.py` is ready) and an AI key with a
  spend cap (paid wording stays off until then).
- The push, the first CI run and the deploy (rerun gitleaks after committing: PUSH.md step 2).
- Station data for Dwarka Sector 21: the shipped city export already contains the real
  "Dwarka-Sector 8, Delhi - DPCC" column (`tools/import_portal.py` imports it), but the
  station's published coordinates still need a recorded source before it can be matched.
