# Lighthouse user flow

Run on 2026-11-28 by `make lighthouse-flow` (`web/scripts/lighthouse-flow.mjs`) against the
built app served by uvicorn on http://127.0.0.1:8000, as `make demo` serves it.
Lighthouse 12.8.2, HeadlessChrome/158.0.0.0, mobile form factor, simulate throttling.

The flow opens the household page, chooses the example household, then audits Today, Ask, RWA
and Help with that plan loaded. Only the navigation step gets a performance score: Lighthouse
reports a timespan or snapshot as the number of performance audits passed, and a timespan has
no accessibility or SEO category ("n/a").

| Step | Performance | Accessibility | Best practices | SEO |
|---|---:|---:|---:|---:|
| Household (first visit, navigation) | 92 | 100 | 100 | 100 |
| Choose the example household (timespan) | 31/35 audits | n/a | 100 | n/a |
| Today (snapshot) | 4/4 audits | 100 | 100 | 100 |
| Ask (snapshot) | 4/4 audits | 100 | 100 | 100 |
| RWA (snapshot) | 4/4 audits | 100 | 100 | 100 |
| Help (snapshot) | 4/4 audits | 100 | 100 | 100 |

Performance audits not passed:

- Choose the example household (timespan): `cumulative-layout-shift` (Cumulative Layout Shift: 0.174)
- Choose the example household (timespan): `cls-culprits-insight` (Layout shift culprits)
- Choose the example household (timespan): `uses-text-compression` (Enable text compression: Est savings of 34 KiB)
- Choose the example household (timespan): `layout-shifts` (Avoid large layout shifts: 3 layout shifts found)

The full report (all audits per step) is written to `web/.lighthouseci/flow-report.html`,
which is not committed. Numbers move a little between runs and machines.
