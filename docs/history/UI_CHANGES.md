> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# UI redesign — changes

Scope: `web/` only. One read-only API addition: `series`, `series_source_id`,
`series_evidence` and `markers` on the plan response. Calculators, planner, safety rules, AI
validators, API semantics, copy claims and the CSP are unchanged. The before and after
screenshots (5 routes × 360/768/1280 px) were removed on 28 Nov 2026 to keep the repository
under its size limit; the current screens are in the README.

## Design tokens (`web/src/styles/tokens.css`)

**Colour (light):**
`--bg #F7F5F0`, `--surface #FFFFFF`, `--surface-2 #F0EDE6`, `--ink #1C2321`, `--ink-2 #4B5552`,
`--line #DDD8CE`, `--line-strong #8A8378`, `--primary #0F5E57` (with white text),
`--primary-soft #E3F0EE`, `--accent #C26A12`, `--accent-ink #8A4B0C`, `--danger #B3261E` (with white
text), `--danger-text #B3261E`, `--good #1E6B3A`, `--warn-bg #FFF4E0`, `--warn-ink #7A4306`,
`--archive #42566B`.

**Dark mode:** a full override under `prefers-color-scheme: dark`. Its contrast is checked by the
same script.

**State chips:** each state pairs a colour with an icon and a word.

| State | Colour | Icon |
|---|---|---|
| Estimate | teal | calculator |
| Known zero | green | check-circle |
| Unknown | grey | help-circle |
| No change claimed / blocked | red | shield |
| Simulated | amber | flask |
| Archived observation | blue-grey | archive |

**Chart ramp:** sand → charcoal-brown, `--ramp-1…5`. Every bar has a `--bar-stroke` outline that
gives at least 3:1 against the card. No NAQI colours or labels are used on hourly PM2.5.

**Typography:**
- Plus Jakarta Sans Variable, self-hosted, Latin subset only, via a local `@font-face` from the
  pinned `@fontsource-variable/plus-jakarta-sans@5.3.0`.
- Noto Sans Devanagari and Gurmukhi are kept.
- Numbers use `tabular-nums`.
- Hindi text gets `line-height: 1.7` and no letter-spacing.
- Scale:

  | Element | Size |
  |---|---|
  | Hero number | 44 / 36 px |
  | h1 | 32 / 26 px |
  | h2 | 22 px |
  | Body | 16 px |
  | Meta (smallest) | 13 px |

**Layout:**
- Spacing scale 4 / 8 / 12 / 16 / 24 / 32 / 48.
- Radius 14 px for cards, 10 px for controls, 999 px for pills.
- One soft shadow.
- Maximum width 1120 px; a single column under 720 px.

**Motion:** 180 ms ease-out on hover, focus and disclosure only. All of it is off under
`prefers-reduced-motion`.

**Focus:** a 3 px `--focus` outline with a 2 px offset. On red, the focus ring is white plus a
dark ring.

## Components (`web/src/components/`)

- **Shell:**
  - `AppShell` (in `AppShell.tsx`), containing `TopBar`, `ContextPill`, `TabNav` and `BottomNav`.
  - `TopBar` holds an original SVG brand mark (`BrandMark` in `icons.tsx`), the replay context
    pill, the EN/हिं switch and an always-visible red "Get help".
- **`ui.tsx`:**
  - `Button` with primary / secondary / tertiary / danger variants, at least 44 px tall, with
    loading and disabled states.
  - `Card`, `StateChip`, `Banner`, `Skeleton`, `Toast` (aria-live polite) and `Toggle` (a
    switch).
  - `ChoiceTile` (native radio; the name is the label, the hint is linked by `aria-describedby`).
  - `SlotValue` and `ReceiptTile`.
- **Charts and controls:**
  - `DayChart` (hand-built SVG) and the lazy `DayTable`.
  - `RangeBar`.
  - `Stepper`.
  - `SourcePill` / `SourcePills`, plus the lazy `SourceDrawer` (native modal `<dialog>`; focus
    returns to the pill).
  - `EmergencyHero`.
- **Tests:** every component has JSDoc and an RTL + jest-axe test in `components.test.tsx` or
  `DayChart.test.tsx`.

Lucide icons are imported one by one from the pinned `lucide-react@1.77.0`, and every one is
`aria-hidden` beside a text label.

## Contrast (`npm run contrast`, WCAG 2.x)

| Pair | Light | Dark | Needs |
|---|---:|---:|---:|
| Body text (`--ink` on `--bg`) | 14.69 | 16.05 | 4.5 |
| Secondary text (`--ink-2` on `--bg`) | 7.08 | 10.08 | 4.5 |
| Secondary text on card | 7.72 | 9.06 | 4.5 |
| Primary button text | 7.61 | 8.18 | 4.5 |
| Danger button text | 6.54 | 6.54 | 4.5 |
| Danger text on card (Help tab, blocked chip) | 6.54 | 7.25 | 4.5 |
| Help call button (`#8F1D17` on white) | 8.91 | 8.91 | 4.5 |
| Chart bar outline vs card | 6.52 | 10.07 | 3 |
| Focus ring vs page | 6.99 | 8.80 | 3 |
| Input border vs card | 3.75 | 5.68 | 3 |

`npm run contrast` checks every pair, and `make web-check` runs it. Playwright also measures the
Help call button's computed colours: at least 4.5:1, no underline, and a visible focus ring.

## Bundle (gzip)

| | Before | After |
|---|---:|---:|
| Initial route JS | 61.5 KiB | 72.2 KiB (budget 200 KiB) |
| Lazy chunks | 1.8 KiB (Ask, Rwa) | 4.1 KiB (Ask 1.7, Rwa 1.4, SourceDrawer 0.7, DayTable 0.4) |
| Fonts (raw woff/woff2) | 141.7 KiB | 168.4 KiB (+ Plus Jakarta Sans Latin) |

## Hourly series (API addition)

`plan.series` lists the 24 IST hours the ranking used. Each hour has `label`, `value` (a decimal
string or `null`) and `status` (`reported` or `missing`). `plan.markers` carries the usual window,
the best window, the allowed span, the fixed events and the axis ticks. Ticks are the highest
reading rounded up to the registry's new `chart_axis_step`. Source and evidence are `obs.av.nov`
and `archived observation`.

The test `tests/test_planner.py::test_series_matches_archive_csv_and_markers_match_ranking`
checks:
- the series against the archive CSV: 24 items, 23 values, 11:00–12:00 null
- the markers against the ranking

## Test selectors that changed, and why

None of these weakens an assertion.

**`App.test.tsx`:**
- **Hero region:** region "Errand" became "Your best move today", because the errand is now the
  plan hero.
- **Explain:** the "Why this plan?" disclosure became an "Explain this plan" button, so the panel
  is inline.
- **Order:** the order card became the order strip; the same date and AQI text is now asserted
  there.
- **Copy:** "Copy notice text" became "Copy notice", and the test now also asserts the
  "Copied. Nothing was sent." toast.
- **Sources:** the raw-ID text "sources plants.review" is replaced by a human-named pill
  ("Cummings & Waring"). The test now opens the drawer and checks that focus returns to the pill,
  which is stronger.
- **Two ambiguous queries tightened:**
  - "Not sure" now uses a radio role, because two radios share the label.
  - The evidence text is asserted on the chip, because it also appears in "How we calculated
    this".
- **Renamed tests:** the R20 and R25 tests were renamed, and the risk map was updated. The R25 UI
  digit scan also allows `series` / `markers` strings, which come from the server.

**`e2e/main.spec.ts` (E01):**
- "My household" link became "Household".
- "Build my plan" is reached after three "Continue" steps.
- The headline is asserted as the hero heading ("Move the errand to 12:00–12:30").
- The hero region name changed.
- The copy button is renamed, as above.
- The chart's accessible name, including the missing hour, is now asserted.

## New tests

- **Components:** `components.test.tsx`, with eight describe blocks covering every component and
  axe.
- **Chart:** `DayChart.test.tsx`:
  - 24 hours: 23 bars plus one hatched "no reading" gap
  - the best-window bracket equals `markers.best_window`
  - the fixed pickup marker
  - the aria-label mentions the missing hour
  - the table view equals `series`
  - axe
- **Household:** step focus moves to the heading, and safety gates "Continue".
- **Playwright (`e2e/layout.spec.ts`):**
  - no horizontal page scroll on any route at 360 / 768 / 1280 px
  - the bottom tab bar is visible at 360 px and hidden on desktop
  - Help call button contrast and focus ring
  - logical tab order through the shell

## Not done / limits

- The screenshot pane used during review was 268 px wide, below the 360 px target. The brand name
  collapses to the mark there so "Get help" always fits; the automated gates cover 360 px and up.
- `@lhci/cli` runs through a pinned `npx` (not a dependency), so `npm audit` stays clean.
- Lighthouse ran on the build machine in its OS dark mode: accessibility 100, best practices 100.
