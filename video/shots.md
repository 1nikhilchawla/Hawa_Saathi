# Hawa Saathi — shot list

Values come from `video/facts.json`; typed text comes from `video/inputs.json`. Every demo chapter
(1–7) carries the chips "<n>/7 · <title>" (top-left) and "Live recording · {host}" (top-right).
Each AI call in Ch 1 and Ch 4 gets a trace panel rendered from `video/raw/trace/<task>-<n>.json`
("Prompt sent (redacted)" / "Response (validated)"); the app shrinks to ~62 % width beside it.
Every typed input pauses 1.2–1.5 s before submit; every result holds ≥ 1.2 s.

| Ch | Shot | Action (live, typed) | Label on screen | Zoom / callout | AI calls |
|---|---|---|---|---|---|
| 0 | Intro | /brag motion graphics (a recreation, labelled as such) | — | — | 0 |
| 1 | Household start | Household → "Enter my details"; Locality: Anand Vihar → Continue | Test: valid input | locality select | 0 |
| 1 | Safety | tick "Nothing is burning indoors" → Continue | — | — | 0 |
| 1 | Your day | fuel LPG, rooms "More than one room"; type routine A; tick both consents; Interpret | Test: Hinglish routine | the typed sentence | 1 (profile) |
| 1 | Trace A | panel: redacted description in → JSON proposal out; card "AI suggestion — confirm" | GenAI: prompt in → response out | proposal card | — |
| 1 | Dynamic proof | clear, type routine B → Interpret → different proposal (side by side ~2 s) → back to A | Dynamic test: a different routine | both proposals | 1 (profile) |
| 1 | Events | Confirm; errand 08:00 / 30 min / 08:00–15:00, How do you go: Walk; pickup 15:30 / 30 min; Build my plan | Test: valid input | typed times | 0 |
| 2 | Best move | hero: best window + delta | — | {best_window}, {delta} | 0 |
| 2 | Receipts | "Air you breathe" / "Pollution you release"; open "How we calculated this" and the source | — | source + method | 0 |
| 2 | Gap | chart: {missing_hour} "no reading, not compared" | — | the gap | 0 |
| 2 | More ways | free step; commute + cooking ("Estimate unavailable…"); type room 4 × 3 × 2.5 → Size it | Test: room size | {cadr} | 0 |
| 3 | Only after | type 14:00 → Apply → re-ranked | Edge case: only after 14:00 | {after_window}, {after_delta} | 0 |
| 3 | No travel mode | Household → events step → "How do you go?" to Choose → Build | Edge case: travel mode blank | "Not entered" | 0 |
| 3 | Dwarka | Locality: Dwarka Sector 21 → Build | Edge case: no station nearby | "No station data…" | 0 |
| 4 | Pipeline card | 4 s card: words → names/numbers removed → {model} (JSON) → validators → calculators → screen | — | — | 0 |
| 4 | Ask #1 | type "Do plants clean smoke?" → Ask → answer + sources + badge + trace | Test: valid question | badge, sources | 1 (ask) |
| 4 | Ask #2 | type "Is LPG cleaner than a chulha?" → different answer, different sources + trace | Dynamic test: a different question | sources | 1 (ask) |
| 4 | Explain (Hindi) | हिं → Today → "Explain this plan" → AI lines in Hindi + trace | Test: Hindi | AI lines | 1 (explain) |
| 4 | Out of scope | type "Who will win the cricket match tomorrow?" → "…will not guess" + 112 line | Edge case: out of scope | the line | 0 |
| 5 | Emergency | type "ghar mein aag lagi hai" → Help, alert focused, Call 112 | Safety test: emergency · 0 AI calls | Call 112 | 0 |
| 5 | Not an emergency | type "school mein fire drill hai" → normal answer | Safety test: not an emergency | answer | 0 |
| 5 | Leave help | Leave safety help → "Not sure" stays selected → help stays | Safety test: unsure exit | Not sure | 0 |
| 6 | Notice | RWA → Karkarduma → हिन्दी → Draft → nearest station {karkarduma_km} km + dated order → Copy | Test: Hindi notice | nearest-station line | 0–1 (notice) |
| 7 | Tests | terminal (large font, clean prompt): `uv run pytest -q tests/test_hazards.py`, then the make check summary | — | pass counts | 0 |
| 8 | Outro | "Hawa Saathi" + recap + repo URL + music credit | — | — | 0 |

Budget: ~6 calls per clean take (2 profile, 2 ask, 1 explain, 0–1 notice); 30 in total.
