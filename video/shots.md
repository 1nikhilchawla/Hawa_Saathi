# Hawa Saathi — shot list (as cut)

Values come from `video/facts.json`; typed text comes from `video/inputs.json`. The app plays framed
at 84 % on its own background; the bottom band carries the chips "<n>/7 · <title>" and
"Live recording · {host}" plus the burned-in captions. Each AI call shown gets a trace panel rendered
from `video/raw/trace/<task>-<n>.json` ("Prompt in · redacted" / "Reply out · validated") while the
app steps aside to 62 %. Typed inputs keep a ≥ 1.2 s pause before submit; results hold while they
are narrated. Edit decisions live in `video/edit.json`, overlays in `video/overlays.json`.

| Ch | Shot | Action (live, typed) | Label on screen | Zoom / panel | AI calls |
|---|---|---|---|---|---|
| 0 | Intro | /brag motion graphics, labelled "Motion graphics · recreated from the app" | — | — | 0 |
| 1 | Household start | Today → "Set up my household"; Locality: Anand Vihar → Continue | — | — | 0 |
| 1 | Safety | tick "Nothing is burning indoors" (fuel and rooms are set off the cut) | — | — | 0 |
| 1 | Your day | type routine A; tick both consents; Interpret | Test input · routine A | — | 1 (profile) |
| 1 | Trace A | redacted description in → `fixed: pickup`, `can move: errand` out; Confirm | — | trace panel | — |
| 1 | Dynamic proof | clear, type routine B → Interpret → `fixed: shift`, `can move: none` | Test input · routine B | trace panel | 1 (profile) |
| 1 | Events | (routine A restored off camera) "Use 08:00 as the errand start" → the plan | — | — | 0 |
| 2 | Best move | hero: {best_window}, {delta} less | — | heading + air receipt | 0 |
| 2 | Receipts | "Air you breathe" / "Pollution you release"; "How we calculated this"; the source | — | source held | 0 |
| 2 | Gap | chart: {missing_hour} "no reading, not compared" | — | the chart | 0 |
| 2 | More ways | free step; "Estimate unavailable…"; type room 4 × 3 × 2.5 → Size it | Test input · room size | {cadr} | 0 |
| 3 | Only after | type 14:00 into the hour field → Apply → re-ranked (checked on screen by the recorder) | Edge case · only after | {after_window}, {after_delta} | 0 |
| 3 | No travel mode | Household → events → "How do you go?" blank → Build → "Not entered" | Edge case · how we travel | — | 0 |
| 3 | Dwarka | Locality: Dwarka Sector 21 → Build → "No station data…" | Edge case · locality | — | 0 |
| 4 | Pipeline card | 6.5 s: your words → redacted → {model} (strict JSON) → validators → calculators | — | — | 0 |
| 4 | Ask | type "Do plants clean smoke?" → answer, sources, "AI-written from 3 checked sources" | Test input · question | trace panel | 1 (ask) |
| 4 | Explain (Hindi) | हिं → Today → "यह योजना समझाएँ" → Hindi lines; reply keeps `{best_window}` for the app | — | trace panel | 1 (explain) |
| 4 | Out of scope | type "Who will win the cricket match tomorrow?" → "…will not guess" + 112 line | Edge case · out of scope | the card | 0 |
| 5 | Not an emergency | type "school mein fire drill hai" → no emergency takeover | Test input · safety | question + answer | 0 |
| 5 | Emergency | type "ghar mein aag lagi hai" → help takes focus, Call 112; 0 AI calls (checked) | Test input · safety | — | 0 |
| 6 | Notice | RWA → Karkarduma → हिन्दी → Draft → nearest station {karkarduma_km} km → Copy | Test input · RWA notice | nearest-station line | 1 (notice) |
| 7 | Tests | terminal: `grep` of the recorded `make check` log (pytest, vitest, check_repo lines) | — | — | 0 |
| 8 | Outro | "Hawa Saathi", recap, AI / data / music credits, "link in the description" | — | — | 0 |

Recorded but cut for the 3:50 cap: a second Ask question, the "Not sure" exit from help, and a
single-file `pytest` run. AI calls: 7 per take (3 profile: A and B on camera, A again off camera
to restore it; 2 ask; 1 explain; 1 notice), two takes = 14 of the 30 allowed; the Ch 3 retake made 0.
