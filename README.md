# Hawa Saathi

Hawa Saathi helps Delhi caregivers plan a day around smog and fixed commitments such as school pickup.
It uses station readings to compare flexible errands and shows separate receipts for outdoor contact and direct emissions.
The app also offers indoor actions, grounded answers, draft notices for resident groups and emergency help when a hazard is reported.

**LIVE_URL:** <https://hawa-saathi.antideploy.app> · Antideploy, build 0.2.1, redeployed 29 Nov 2026.\
**VIDEO_URL:** [Demo video (3:44)](https://drive.google.com/file/d/1GrdpUBiRRp5ARue6zK0OEezEddtGIHnh/view?usp=sharing)

Hosted AI uses Anthropic `claude-haiku-5-5` in `mode: model` with a 300-call daily cap, while local defaults use checked templates.

## Quick start

Use Python 3.12 with [uv](https://docs.astral.sh/uv/), Node 22 with npm, and GNU Make. On Windows,
`mingw32-make` can run the same targets.

```sh
make bootstrap
make check
make demo
```

Open `http://127.0.0.1:8000/#/profile` and choose **Try an example household**.
The recorded example moves the errand to 12:00–12:30 while keeping school pickup fixed.

![Today in the example household, with the station reading, plan and receipts](docs/screenshots/example-today-1280.webp)

[See the screenshot gallery](docs/SCREENSHOTS.md).

## How it works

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

- The browser and API check safety before routine advice. Emergency help remains available offline.
- The planner resolves the locality, station and dated order. It preserves fixed commitments and ranks eligible windows for a flexible errand.
- Calculators produce separate receipts for station-based outdoor contact and direct emissions. Sources, units and limitations travel with each result.
- Explanations, questions and resident notices use checked templates by default. With consent and an enabled provider, the model works from allowed phrases and vetted evidence.
- The server validates every model result and fills factual values itself. Unavailable or rejected results use the checked template.
- Household inputs stay in browser memory. Requests for optional AI use redacted text or structured facts, and private responses stay out of the offline cache.

## Project layout

- [`app/`](app) holds the FastAPI routes, planner, calculators, safety rules and AI tasks.
- [`web/`](web) holds the React UI, offline support and browser tests.
- [`data/`](data), [`config/`](config) and [`contracts/`](contracts) contain evidence, constants and output schemas.
- [`tests/`](tests) and [`tools/`](tools) contain offline tests, fixtures, repository checks and maintenance scripts.
- [Deployment](docs/DEPLOY.md), [verification](docs/VERIFICATION.md) and [historical records](docs/history) live in `docs/`.

## Quality checks

[![check](https://github.com/1nikhilchawla/Hawa_Saathi/actions/workflows/check.yml/badge.svg)](https://github.com/1nikhilchawla/Hawa_Saathi/actions/workflows/check.yml)

- Ruff, ESLint and Prettier enforce lint and formatting rules.
- Strict mypy and TypeScript check the Python app and web types.
- Pytest runs unit, property and API tests, with coverage minimums for the calculators, safety, AI and API.
- Tests check security headers, request limits, input validation and privacy handling.
- Vitest tests the UI and runs accessibility assertions. The web build checks colour contrast.
- The production web build checks the JavaScript bundle budget.
- Repository checks verify source IDs, test references, documentation links and the generated UI fixture.
- CI also runs Playwright, Lighthouse and an in-process benchmark with mocked upstreams.

See [verification evidence](docs/VERIFICATION.md) for the test counts, timings, accessibility results and commands.

## Known limitations

- The station archive covers Anand Vihar on 12 Nov 2026. One hour is missing. Live station readings need an OpenAQ key, and localities without a suitable station show no station data.
- CAMS gives a regional model estimate. It only informs timing when a fresh station reading and the other eligibility checks agree.
- Latest-mode freshness currently compares a window contact difference with a concentration gap; equal for 1-hour windows, scaled otherwise.
- Optional AI requires consent, a provider key, `ENABLE_PAID_AI=true` and a daily cap. The hosted AI notice had no screenshot because the release capture ran out of its call budget.
- A clinician has yet to review emergency wording, and a native speaker has yet to review the Hindi. Manual screen-reader, 200% zoom and teach-back checks remain pending.
- Outdoor contact is a station-based comparison for the same route and duration. Direct emissions estimates cover the stated household actions and conditions.

## License and credits

Code is [MIT licensed](LICENSE). CPCB/DPCC monitoring data is distributed by EnviroCatalysts under
the publisher’s terms. Forecasts come from Open-Meteo and the Copernicus Atmosphere Monitoring
Service. Noto Sans Devanagari and Gurmukhi are distributed under the [SIL Open Font License](web/public/OFL.txt).
See the [source register](data/sources.json) and [archive provenance](data/provenance.json).
