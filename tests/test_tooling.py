"""Tooling: the portal importer (T01–T03), the OpenAQ backfill (T04–T06) and the E02 build
quality checks that can run offline (benchmark statistics, CI gates, budgets)."""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import shutil
import subprocess
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from app.config import ROOT, load_json
from tools.bench import measure, percentile
from tools.import_portal import Imported, import_portal
from tools.openaq_backfill import BackfillError, Recorder, backfill

RAW = ROOT / "data/raw/delhi-pm25-2026-11-12.csv"
PROVENANCE = load_json("provenance.json")


def _import(station: str, raw: bytes | None = None) -> Imported:
    return import_portal(
        RAW.read_bytes() if raw is None else raw,
        raw_path="data/raw/delhi-pm25-2026-11-12.csv",
        station=station,
        source_id="obs.av.nov",
        source_url="https://airquality.aqmsat.com/downloads",
        retrieved_on="2026-11-22",
    )


# ---------------------------------------------------------------- T01–T03 portal importer


def test_t01_portal_import_reproduces_the_shipped_archive_byte_for_byte() -> None:
    result = _import("Anand Vihar, Delhi - DPCC")
    shipped = (ROOT / "data/archive/anand-vihar-pm25-2026-11-12.csv").read_bytes()
    assert result.extract == shipped
    derived = result.manifest["derived"]
    raw = result.manifest["raw"]
    assert derived["sha256"] == PROVENANCE["derived"]["sha256"]  # type: ignore[index]  # Provenance fixture has these hashes.
    assert raw["sha256"] == PROVENANCE["raw"]["sha256"]  # type: ignore[index]  # Provenance fixture has these hashes.
    assert result.manifest["slots"] == 24
    assert result.manifest["reported"] == 23
    assert result.manifest["missing"] == PROVENANCE["missing"]


def test_t02_another_station_keeps_every_published_cell_and_every_gap() -> None:
    station = "Dwarka-Sector 8, Delhi - DPCC"
    result = _import(station)
    rows = result.extract.decode("utf-8").splitlines()[1:]
    assert len(rows) == result.manifest["slots"] == 24
    blanks = [r for r in rows if ",missing," in r]
    assert len(blanks) == len(result.manifest["missing"])  # type: ignore[arg-type]  # Missing intervals are a list.
    assert all(station in r for r in rows)


def test_t03_portal_import_refuses_unknown_units_stations_and_broken_sequences() -> None:
    raw = RAW.read_bytes()
    with pytest.raises(ValueError, match="units"):
        _import("Anand Vihar, Delhi - DPCC", raw.replace("µg/m³".encode(), b"ppb", 1))
    with pytest.raises(ValueError, match="exactly one column"):
        _import("Nowhere, Delhi - DPCC")
    text = raw.decode("utf-8-sig").splitlines()
    gap = "\n".join([*text[:5], *text[6:]]).encode("utf-8")
    with pytest.raises(ValueError, match="sequence"):
        _import("Anand Vihar, Delhi - DPCC", gap)


# ---------------------------------------------------------------- T04–T06 OpenAQ backfill

KEY = "openaq-secret-sentinel-1234"
NOW = datetime(2026, 11, 20, tzinfo=UTC)


def _hour(start: datetime, value: float, *, flagged: bool = False) -> dict[str, object]:
    end = start + timedelta(hours=1)
    return {
        "value": value,
        "parameter": {"name": "pm25", "units": "µg/m³"},
        "period": {
            "datetimeFrom": {"utc": start.isoformat().replace("+00:00", "Z")},
            "datetimeTo": {"utc": end.isoformat().replace("+00:00", "Z")},
        },
        "coverage": {"percentComplete": 100},
        "flagInfo": {"hasFlags": flagged},
    }


class OpenAQ:
    """Mock OpenAQ: one PM2.5 and one PM10 sensor; 22 of 24 hours, one of them flagged."""

    def __init__(self) -> None:
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        assert request.headers["X-API-Key"] == KEY
        if "/locations/" in request.url.path:
            return httpx.Response(
                200,
                json={
                    "results": [
                        {"id": 11, "parameter": {"name": "pm25", "units": "µg/m³"}},
                        {"id": 12, "parameter": {"name": "pm10", "units": "µg/m³"}},
                    ]
                },
            )
        first = datetime(2026, 11, 11, 18, 30, tzinfo=UTC)  # 00:00 IST on 12 Nov
        rows = [
            _hour(first + timedelta(hours=i), 100 + i, flagged=i == 7)
            for i in range(24)
            if i not in (3, 11)
        ]
        return httpx.Response(200, json={"results": rows})


def test_t04_backfill_without_a_key_fetches_nothing(tmp_path: Path) -> None:
    mock = OpenAQ()
    with (
        httpx.Client(transport=httpx.MockTransport(mock)) as client,
        pytest.raises(BackfillError),
    ):
        backfill(235, date(2026, 11, 12), date(2026, 11, 13), key="", out=tmp_path, client=client)
    assert mock.requests == []


def test_t05_backfill_keeps_raw_bytes_hashes_and_gaps_and_never_writes_the_key(
    tmp_path: Path,
) -> None:
    mock = OpenAQ()
    with httpx.Client(transport=httpx.MockTransport(mock)) as client:
        manifest = backfill(
            235,
            date(2026, 11, 12),
            date(2026, 11, 13),
            key=KEY,
            out=tmp_path,
            client=client,
            now=lambda: NOW,
        )
    for raw in manifest["raw"]:  # type: ignore[attr-defined]  # Raw manifest entries are a list.
        data = (tmp_path / raw["path"]).read_bytes()
        assert hashlib.sha256(data).hexdigest() == raw["sha256"]
        assert len(data) == raw["bytes"]
    (extract,) = manifest["extracts"]  # type: ignore[misc]  # This fixture records one extract.
    assert extract["sensor_id"] == 11
    assert extract["slots"] == 24
    assert extract["statuses"] == {"reported": 21, "suspect": 1, "missing": 2}
    assert [m[0] for m in extract["missing"]] == [
        "2026-11-12T03:00:00+05:30",
        "2026-11-12T11:00:00+05:30",
    ]
    rows = (tmp_path / extract["path"]).read_text(encoding="utf-8").splitlines()
    assert len(rows) == 25
    assert rows[4].split(",")[4:7] == ["", "µg/m³", "missing"]
    for path in tmp_path.iterdir():
        assert KEY not in path.read_text(encoding="utf-8")
    assert json.loads((tmp_path / "manifest.json").read_text(encoding="utf-8")) == manifest


def test_t06_backfill_refuses_hosts_outside_the_allowlist(tmp_path: Path) -> None:
    with httpx.Client(transport=httpx.MockTransport(OpenAQ())) as client:
        recorder = Recorder(client, KEY, tmp_path)
        with pytest.raises(BackfillError, match="host not allowed"):
            recorder.get("https://evil.example/v3/sensors", "x.json")
        with pytest.raises(BackfillError, match="host not allowed"):
            recorder.get("http://api.openaq.org/v3/sensors", "x.json")
    assert list(tmp_path.iterdir()) == []


# ---------------------------------------------------------------- E02 build quality


def test_e02_benchmark_reports_nearest_rank_percentiles_and_aborts_on_errors() -> None:
    samples = [float(v) for v in range(1, 21)]
    assert percentile([1, 2, 3, 4], 0.5) == 2
    assert percentile(samples, 0.5) == 10.0
    assert percentile(samples, 0.95) == 19.0

    async def ok(_i: int) -> httpx.Response:
        return httpx.Response(200)

    async def failing(_i: int) -> httpx.Response:
        return httpx.Response(503)

    assert len(asyncio.run(measure(3, ok, lambda: None))) == 3
    with pytest.raises(RuntimeError, match="503"):
        asyncio.run(measure(3, failing, lambda: None))


def test_cached_benchmark_warms_the_exact_timed_request(monkeypatch: pytest.MonkeyPatch) -> None:
    from tools import bench

    upstream = bench.upstream
    measure_cohort = bench.measure
    provider_calls = []
    timed_calls = []

    def record_upstream(request: httpx.Request) -> httpx.Response:
        if request.url.host == "api.anthropic.com":
            provider_calls.append(request)
        return upstream(request)

    async def record_timed(_n, call, before):
        start = len(provider_calls)
        samples = await measure_cohort(1, call, before)
        timed_calls.append(len(provider_calls) - start)
        return samples

    monkeypatch.setattr(bench, "upstream", record_upstream)
    monkeypatch.setattr(bench, "measure", record_timed)
    monkeypatch.setattr(bench, "_report", lambda *_args: None)
    assert asyncio.run(bench.main()) == 0
    assert timed_calls[3:5] == [1, 0]


def test_ai_live_check_ignores_malformed_usage() -> None:
    from tools.ai_live_check import usage

    assert usage({"usage": [1]}) == (None, None)


@pytest.mark.parametrize("returncode", [2, 5])
def test_repo_check_reports_failed_pytest_collection(monkeypatch, returncode) -> None:
    from tools import check_repo

    def unsuccessful(command, **_kwargs):
        return subprocess.CompletedProcess(
            command, returncode, "tests/test_api.py::test_one\n", "collection failed"
        )

    monkeypatch.setattr(check_repo.subprocess, "run", unsuccessful)
    with pytest.raises(RuntimeError, match=rf"pytest.*exited {returncode}") as failure:
        check_repo._pytest_collect_output()
    assert "collection failed" in str(failure.value)
    assert "test_one" not in str(failure.value)


def test_repo_check_reports_failed_node_probe(monkeypatch, capsys) -> None:
    from tools import check_repo

    errors = "\n".join(f"stderr line {i:02d}" for i in range(1, 25))

    def unsuccessful(command, **_kwargs):
        return subprocess.CompletedProcess(command, 2, '{"testResults":[]}', errors)

    monkeypatch.setattr(check_repo.subprocess, "run", unsuccessful)
    monkeypatch.setattr("sys.argv", ["check_repo.py", "--require-complete"])
    assert check_repo.main() == 1
    output = capsys.readouterr().out
    assert "node_modules/vitest/vitest.mjs" in output
    assert "exited 2" in output
    assert "stderr line 04" not in output
    assert "stderr line 05" in output
    assert "stderr line 24" in output
    assert "check_repo: 1 problem(s)" in output


def ci_commands() -> str:
    """The workflow text plus every Makefile recipe CI reaches through `run: make <target>`.

    Make variables are expanded to their command names and quotes dropped, so a gate counts
    whether the workflow runs it directly or through `make check`.
    """
    workflow = (ROOT / ".github/workflows/check.yml").read_text(encoding="utf-8")
    deps: dict[str, list[str]] = {}
    recipes: dict[str, list[str]] = {}
    target = ""
    for line in (ROOT / "Makefile").read_text(encoding="utf-8").splitlines():
        rule = re.match(r"^([\w-]+):(?!=)(.*)$", line)
        if rule:
            target = rule.group(1)
            deps[target] = rule.group(2).split()
            recipes[target] = []
        elif line.startswith("\t") and target:
            recipes[target].append(line.strip())
    todo = re.findall(r"run: make ([\w-]+)", workflow)
    todo += re.findall(r"^\s+make ([\w-]+)$", workflow, re.MULTILINE)
    seen: set[str] = set()
    while todo:
        name = todo.pop()
        if name in seen or name not in deps:
            continue
        seen.add(name)
        todo.extend(d for d in deps[name] if not d.startswith("web/"))
    reached = "\n".join(line for name in sorted(seen) for line in recipes[name])
    expanded = re.sub(r"\$\((UV|NPM|NPX)\)", lambda m: m.group(1).lower(), reached)
    return (workflow + "\n" + expanded).replace('"', "")


def test_align04_ai_live_check_is_opt_in_and_never_runs_in_ci(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The paid live check has a make target that does not pass --yes-paid-calls itself, the
    script refuses to run without that flag, and CI never reaches it (directly or via make)."""
    from tools import ai_live_check

    makefile = (ROOT / "Makefile").read_text(encoding="utf-8")
    recipe = re.search(r"^ai-live-check:.*\n\t(.+)$", makefile, re.MULTILINE)
    assert recipe is not None
    assert "tools/ai_live_check.py" in recipe.group(1)
    assert "--yes-paid-calls" not in recipe.group(1)
    workflow = ci_commands()
    assert "ai_live_check" not in workflow
    assert "ai-live-check" not in workflow
    monkeypatch.setattr("sys.argv", ["ai_live_check.py"])
    with pytest.raises(SystemExit, match="Refusing to make paid calls"):
        ai_live_check.main()


def test_e02_ci_runs_every_gate_and_the_budgets_hold_their_limits() -> None:
    workflow = ci_commands()
    for step in (
        "ruff check",
        "mypy --strict app",
        "pytest --cov=app",
        "--include=app/calculators/* --fail-under=80",
        "--include=app/safety/* --fail-under=80",
        "--include=app/llm/* --fail-under=80",
        "--include=app/api/* --fail-under=80",
        "check_repo.py --require-complete",
        "tools/bench.py",
        "npm audit",
        "npm test",
        "playwright test",
        "lhci/cli",
    ):
        assert step in workflow, step
    lighthouse = (ROOT / "web/lighthouserc.cjs").read_text(encoding="utf-8")
    assert re.search(r"'categories:accessibility': \['error', \{ minScore: 0\.95", lighthouse)
    budget = (ROOT / "web/scripts/bundle-size.mjs").read_text(encoding="utf-8")
    match = re.search(r"BUDGET_KIB = (\d+);", budget)
    assert match is not None
    assert int(match.group(1)) <= 200


# ---------------------------------------------------------------- TEST-01 (CI ready to go green)

WORKFLOW = ROOT / ".github" / "workflows" / "check.yml"


def test_test01_ci_runs_make_check_on_ubuntu_with_local_versions() -> None:
    """The push-triggered workflow runs the same `make check` as a developer, on Linux."""
    text = WORKFLOW.read_text(encoding="utf-8")
    assert "runs-on: ubuntu-latest" in text
    assert re.search(r"^\s+run: make bootstrap$", text, re.MULTILINE)
    assert re.search(r"^\s+run: make check$", text, re.MULTILINE)
    python = (ROOT / ".python-version").read_text(encoding="utf-8").strip()
    pinned_python = re.search(r'PYTHON_VERSION: "([\d.]+)"', text)
    assert pinned_python
    assert pinned_python.group(1).startswith(python)
    node = re.search(r'NODE_VERSION: "(\d+)\.\d+\.\d+"', text)
    engines = json.loads((ROOT / "web" / "package.json").read_text(encoding="utf-8"))["engines"]
    assert node
    assert engines["node"] == f">={node.group(1)}"
    assert "enable-cache: true" in text  # uv cache
    assert "cache: npm" in text
    assert "npm ci" in text or "make bootstrap" in text
    assert "npx playwright install --with-deps chromium" in text


def test_test01_ci_pins_every_action_and_has_no_windows_only_commands() -> None:
    text = WORKFLOW.read_text(encoding="utf-8")
    uses = re.findall(r"uses: (\S+)", text)
    assert uses
    assert all(re.fullmatch(r"[\w.-]+/[\w.-]+@[0-9a-f]{40}", u) for u in uses)
    for windows_only in (
        "npm.cmd",
        "npx.cmd",
        "mingw32-make",
        "powershell",
        "pwsh",
        "cmd /c",
        "\\",
    ):
        assert windows_only not in text


def test_code02_every_nested_function_in_app_has_a_docstring(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The hygiene gate also covers closures and handlers, and app/ has none undocumented."""
    from tools import check_repo

    assert check_repo.check_nested_docstrings() == []
    (tmp_path / "app").mkdir()
    (tmp_path / "app" / "m.py").write_text(
        'def outer():\n    """Outer."""\n\n'
        "    def inner():\n        return 1\n\n    return inner\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(check_repo, "ROOT", tmp_path)
    assert check_repo.check_nested_docstrings() == [
        str(Path("app") / "m.py") + ":4: nested inner has no docstring"
    ]


def test_cq02_no_function_over_60_lines_and_no_component_over_250(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """CQ-02: every Python function in app/ and tools/ stays within 60 lines and every React
    component in web/src within 250. Nothing is exempt, not even the security middleware's
    request handler; methods are reported by their qualified name."""
    from tools import check_repo

    assert check_repo.check_sizes() == []

    def python(name: str, lines: int, pad: str = "") -> str:
        body = "".join(f"{pad}    x{i} = {i}\n" for i in range(lines - 2))
        return f"{pad}def {name}():\n{body}{pad}    return 0\n"

    def component(name: str, lines: int) -> str:
        return (
            f"export function {name}() {{\n"
            + "  const a = 1;\n" * (lines - 3)
            + "  return null;\n}\n"
        )

    (tmp_path / "app" / "api").mkdir(parents=True)
    (tmp_path / "app" / "m.py").write_text(python("long", 61) + python("fits", 60), "utf-8")
    controls = tmp_path / "app" / "api" / "controls.py"
    controls.write_text("class Controls:\n" + python("__call__", 70, "    "), "utf-8")
    (tmp_path / "web" / "src").mkdir(parents=True)
    tsx = component("TooBig", 251) + component("Fits", 250)
    (tmp_path / "web" / "src" / "Big.tsx").write_text(tsx, "utf-8")
    (tmp_path / "web" / "src" / "Big.test.tsx").write_text(component("Huge", 300), "utf-8")
    monkeypatch.setattr(check_repo, "ROOT", tmp_path)
    assert check_repo.check_sizes() == [
        "app/api/controls.py:2: Controls.__call__ is 70 lines (limit 60)",
        "app/m.py:1: long is 61 lines (limit 60)",
        "web/src/Big.tsx:1: component TooBig is 251 lines (limit 250)",
    ]
    controls.write_text("class Controls:\n" + python("__call__", 60, "    "), "utf-8")
    assert check_repo.check_sizes()[0] == "app/m.py:1: long is 61 lines (limit 60)"


def test_low02_every_pseudo_random_call_in_app_is_marked_with_its_reason() -> None:
    """bandit B311: a `random.*` call is only allowed for non-secret values, said in a comment."""
    calls = 0
    for path in sorted((ROOT / "app").rglob("*.py")):
        lines = path.read_text(encoding="utf-8").splitlines()
        for number, line in enumerate(lines):
            if not re.search(r"\brandom\.\w+\(", line):
                continue
            calls += 1
            where = f"{path.relative_to(ROOT)}:{number + 1}"
            assert "# nosec B311" in line, where
            assert lines[number - 1].strip().startswith("# Not a secret:"), where
    assert calls >= 1


def test_q04_the_readme_bench_table_is_written_by_the_bench_tool(tmp_path: Path) -> None:
    """`make bench-doc` only rewrites the marked verification block, which round-trips."""
    from tools import bench

    rows = [
        {
            "cohort": "replay GET /v1/replay",
            "label": "real (in-process)",
            "n": 20,
            "p50_ms": 1.5,
            "p95_ms": 2.75,
        },
    ]
    stamp = "2026-11-28, Linux 6.1, Python 3.12.14"
    block = bench.markdown_block(rows, stamp)
    assert "| replay GET /v1/replay | real (in-process) | 1.50 | 2.75 |" in block
    assert stamp in block
    verification = tmp_path / "VERIFICATION.md"
    verification.write_text(f"before\n{bench.START}\nold\n{bench.END}\nafter\n", encoding="utf-8")
    bench.write_timing_table(rows, stamp, verification)
    assert verification.read_bytes() == (
        f"before\n{bench.START}\n{block}{bench.END}\nafter\n".encode()
    )  # LF on every platform, like the rest of the tree (.gitattributes eol=lf)
    shipped = (ROOT / "docs" / "VERIFICATION.md").read_text(encoding="utf-8")
    current = shipped.split(bench.START + "\n", 1)[1].split(bench.END, 1)[0]
    parsed = bench.parse_block(current)
    assert [r["cohort"] for r in parsed[0]] == [name for name, _label in bench.COHORTS]
    assert bench.markdown_block(*parsed) == current
    assert re.search(r"^bench-doc:", (ROOT / "Makefile").read_text(encoding="utf-8"), re.M)


def test_deploy01_image_runs_uvicorn_as_non_root_on_port_with_a_healthcheck() -> None:
    """§9: two stages, uvicorn with no Server header, non-root, PORT from env, a HEALTHCHECK."""
    text = (ROOT / "Dockerfile").read_text(encoding="utf-8")
    stages = re.findall(r"^FROM (\S+)", text, re.MULTILINE)
    assert len(stages) >= 2
    assert all(re.search(r":\d+\.\d+\.\d+", s) for s in stages)  # pinned base images
    build, run = text.split("\nFROM ", 2)[1], text.split("\nFROM ", 2)[2]
    assert "npm run build" in build
    assert "--from=web" in run
    user = re.findall(r"^USER (\S+)", run, re.MULTILINE)
    assert user
    assert user[-1] not in ("root", "0")
    health = re.search(r"^HEALTHCHECK .*$", run, re.MULTILINE)
    assert health
    assert "/healthz" in health.group(0)
    assert "PORT" in health.group(0)
    cmd = re.search(r"^CMD (.*)$", run, re.MULTILINE)
    assert cmd
    for part in ("uvicorn app.main:app", "--no-server-header", "${PORT", "--workers 1"):
        assert part in cmd.group(1), part
    assert "make" not in cmd.group(1)
    assert "uv run" not in cmd.group(1)
    # Every top-level folder the server reads (app/config.py paths) is in the image.
    config = (ROOT / "app" / "config.py").read_text(encoding="utf-8")
    for folder in sorted(set(re.findall(r'ROOT / "(\w+)"', config))):
        copied = f"COPY {folder}/ {folder}/" in run or (folder == "web" and "web/dist" in run)
        assert copied, folder
    blueprint = (ROOT / "render.yaml").read_text(encoding="utf-8")
    assert "dockerCommand" not in blueprint  # the image's own CMD starts the server
    assert "healthCheckPath: /healthz" in blueprint


def test_deploy02_deploy_doc_names_the_env_and_the_post_deploy_checks() -> None:
    """docs/DEPLOY.md: commands for one HTTPS host, the env vars and what to check afterwards."""
    doc = (ROOT / "docs" / "DEPLOY.md").read_text(encoding="utf-8")
    for needed in (
        "APP_ENV=production",
        "PUBLIC_HTTPS=true",
        "ENABLE_PAID_AI",
        "DAILY_LLM_CALLS",
        "secret",
        "Strict-Transport-Security",
        "/docs",
        "404",
        "Server",
        "/v1/status",
        "docker build",
    ):
        assert needed in doc, needed


def test_c02_push_step_6_fills_the_readme_badge_placeholder() -> None:
    """PUSH.md step 6 replaces exactly the placeholder the README badge carries, or already did."""
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    push = (ROOT / "docs" / "history" / "PUSH.md").read_text(encoding="utf-8")
    replaced = re.findall(r"\.Replace\('([^']+)'", push)
    assert replaced
    assert "<OWNER>/<REPO>" in replaced
    # After step 6 the badge names a real owner/repository instead of the placeholder.
    badge = r"github\.com/[\w.-]+/[\w.-]+/actions/workflows/check\.yml/badge\.svg"
    filled = re.search(badge, readme)
    for placeholder in replaced:
        assert placeholder in readme or filled, placeholder


def test_deploy01_ci_builds_runs_and_probes_the_image_without_pushing() -> None:
    """Round 4b: CI builds the image, runs it on PORT=8080 and probes it; nothing is pushed."""
    text = WORKFLOW.read_text(encoding="utf-8")
    match = re.search(r"^  docker:\n(.*?)(?=^  [\w-]+:\n|\Z)", text, re.MULTILINE | re.DOTALL)
    assert match, "no docker job"
    job = match.group(1)
    assert "runs-on: ubuntu-latest" in job
    assert re.search(r"permissions:\n\s+contents: read", job)
    assert "docker build" in job
    assert "-e PORT=8080" in job
    assert "-p 8080:8080" in job
    probes = {
        "/healthz returns 200": "/healthz",
        "/v1/status is JSON": "json.load",
        "/docs returns 404": "/docs",
        "no Server header": "^server:",
    }
    for what, needle in probes.items():
        assert needle in job, what
    assert "404" in job
    assert "= 200" in job
    for forbidden in ("docker push", "docker login", "packages: write", "id-token"):
        assert forbidden not in job, forbidden


def test_data01_check_archive_asserts_the_ranking_oracles(monkeypatch) -> None:
    """DATA-01: the kit's own oracle finds 12:00 (94.0) and, only after 14:00, 14:00 (105.5)."""
    from decimal import Decimal

    from tools import check_archive

    _, values = check_archive.build_extract()
    assert check_archive.best_window(values) == ("12:00", Decimal("94.0"))
    assert check_archive.best_window(values, after="14:00") == ("14:00", Decimal("105.5"))
    check_archive.verify_figures(values)  # passes on the real archive
    worse_noon = {**values, "12:00": values["12:00"] + 100}
    with pytest.raises(ValueError, match="Ranking"):
        check_archive.verify_figures(worse_noon)


def run_git(*args: str, check: bool = True) -> subprocess.CompletedProcess[bytes]:
    """Run `git <args>` in the repository root (fixed arguments only, no shell)."""
    git = shutil.which("git")
    assert git
    # Fixed arguments only (the repository root); nothing from outside reaches the command.
    return subprocess.run(  # noqa: S603  # Fixed Git arguments.
        [git, "-c", f"safe.directory={ROOT.as_posix()}", *args],
        cwd=ROOT,
        capture_output=True,
        check=check,
    )


def git_output(*args: str) -> str:
    """Output of `git <args>` in the repository root."""
    return run_git(*args).stdout.decode("utf-8")


def tracked_paths() -> list[str]:
    """Every path in the index, whether or not it is on disk."""
    paths = [p for p in git_output("ls-files", "-z").split("\0") if p]
    assert len(paths) > 100
    return paths


def tracked_sizes() -> dict[str, int]:
    """Every tracked file that exists on disk, with its size in bytes."""
    return {p: (ROOT / p).stat().st_size for p in tracked_paths() if (ROOT / p).is_file()}


def test_hyg01_no_tracked_file_is_over_the_size_limit() -> None:
    """HYG-01 / SIZE-01: every committed file stays under `max_tracked_file_bytes` (500 KiB).

    No path is exempt. The 35 MB demo video once passed this gate through a path exemption; it
    now lives on a video host and only its link is in the README.
    """
    from app.config import registry

    limit = registry().int("max_tracked_file_bytes")
    assert limit == 500 * 1024
    too_big = [p for p, size in tracked_sizes().items() if size > limit]
    assert too_big == []


def test_size01_reviewed_gitleaks_findings_point_at_commits_in_this_history() -> None:
    """SIZE-01: the history rewrite gave every commit a new hash; each reviewed false positive in
    `.gitleaksignore` must still name a commit that exists, or the secret scan fails again."""
    entries = [
        line
        for line in (ROOT / ".gitleaksignore").read_text(encoding="utf-8").splitlines()
        if line and not line.startswith("#")
    ]
    assert entries
    # A shallow CI checkout holds only the last commit; there the hashes can only be well formed.
    full_history = git_output("rev-parse", "--is-shallow-repository").strip() == "false"
    for entry in entries:
        commit = entry.split(":", 1)[0]
        assert re.fullmatch(r"[0-9a-f]{40}", commit), entry
        if full_history:
            exists = run_git("cat-file", "-e", f"{commit}^{{commit}}", check=False)
            assert exists.returncode == 0, entry


MARKDOWN_IMAGE = re.compile(r"!\[[^\]]*\]\(([^)\s]+)\)")
MARKDOWN_LINK = re.compile(r"\]\(([^)\s]+)\)")


def markdown_docs() -> list[Path]:
    """The README and every Markdown file in docs/."""
    return [ROOT / "README.md", *sorted((ROOT / "docs").rglob("*.md"))]


def test_size02_screenshots_are_the_readme_set_in_webp_within_budget() -> None:
    """The README and gallery show exactly the tracked WebP screenshots within both budgets.

    Links in documentation resolve and the capture script writes WebP.
    """
    from app.config import registry

    readme, gallery = ROOT / "README.md", ROOT / "docs" / "SCREENSHOTS.md"
    readme_images = MARKDOWN_IMAGE.findall(readme.read_text(encoding="utf-8"))
    assert sum(target.startswith("docs/screenshots/") for target in readme_images) <= 1
    shown = {
        (doc.parent / target).resolve().relative_to(ROOT).as_posix()
        for doc in (readme, gallery)
        for target in MARKDOWN_IMAGE.findall(doc.read_text(encoding="utf-8"))
        if target.startswith(("docs/screenshots/", "screenshots/"))
    }
    sizes = {p: s for p, s in tracked_sizes().items() if p.startswith("docs/screenshots/")}
    assert sizes, "no screenshots tracked"
    assert set(sizes) == shown
    assert [p for p in sizes if not p.endswith(".webp")] == []
    each = registry().int("max_screenshot_bytes")
    total = registry().int("max_screenshots_total_bytes")
    assert (each, total) == (300_000, 2_000_000)
    assert {p: s for p, s in sizes.items() if s > each} == {}
    assert sum(sizes.values()) <= total
    broken = []
    for doc in markdown_docs():
        text = doc.read_text(encoding="utf-8")
        targets = set(MARKDOWN_IMAGE.findall(text)) | {
            t for t in MARKDOWN_LINK.findall(text) if "screenshots/" in t
        }
        for target in sorted(targets):
            if target.startswith(("http://", "https://")):
                continue
            if not (doc.parent / target.split("#")[0]).exists():
                broken.append(f"{doc.relative_to(ROOT)}: {target}")
    assert broken == []
    script = (ROOT / "web" / "scripts" / "screenshots.mjs").read_text(encoding="utf-8")
    for needed in ("libwebp", "'-quality', '80'", ".webp", "max_screenshot_bytes"):
        assert needed in script, needed
    assert ".png" not in script


MEDIA_EXTENSIONS = (".mp4", ".mov", ".webm", ".wav", ".mp3", ".mkv")


def ignored(path: str) -> bool:
    """Whether `.gitignore` ignores `path` (`--no-index`: the answer for a new file)."""
    code = run_git("check-ignore", "-q", "--no-index", path, check=False).returncode
    assert code in (0, 1), path
    return code == 0


def test_size03_the_size_guard_has_no_exemptions() -> None:
    """SIZE-03: with no path exemptions, every tracked file is at most 500 KiB, all of them
    together at most `max_tracked_total_bytes`, no media file is tracked, and `.gitignore` keeps
    video renders, brag output and any MP4 out of a future commit."""
    from app.config import registry

    sizes = tracked_sizes()
    assert max(sizes.values()) <= registry().int("max_tracked_file_bytes")
    assert registry().int("max_tracked_total_bytes") == 6_000_000
    assert sum(sizes.values()) <= registry().int("max_tracked_total_bytes")
    assert [p for p in tracked_paths() if p.lower().endswith(MEDIA_EXTENSIONS)] == []
    for probe in (
        "video/out/hawa-saathi-demo.mp4",
        "video/out/poster.jpg",
        "video/raw/take-1.webm",
        "video/render.mov",
        "video/master/assets/voice.wav",
        "video/intro/render/frame-0001.png",
        "brag-output/brag.mp4",
        "brag-output-2026-11-28-120000/composition/index.html",
        "demo.mp4",
        "docs/demo.mp4",
    ):
        assert ignored(probe), probe
    for source in ("video/record_demo.mjs", "video/facts.json", "video/master/index.html"):
        assert not ignored(source), source


def test_size03_ci_fails_when_the_packed_history_is_over_its_limit() -> None:
    """SIZE-03: CI checks out the full history, prints `git count-objects -vH` and fails when
    `size-pack` is over `max_pack_bytes` (8 MB); the check script parses git's own output."""
    from app.config import registry
    from tools import check_pack_size

    text = WORKFLOW.read_text(encoding="utf-8")
    match = re.search(r"^  repo-size:\n(.*?)(?=^  [\w-]+:\n|\Z)", text, re.MULTILINE | re.DOTALL)
    assert match, "no repo-size job"
    job = match.group(1)
    assert "fetch-depth: 0" in job
    assert "git count-objects -vH" in job
    assert "python3 tools/check_pack_size.py" in job
    limit = registry().int("max_pack_bytes")
    assert limit == 8_000_000
    assert check_pack_size.limit_bytes() == limit
    report = "count: 0\nsize: 0\nin-pack: 1182\npacks: 1\nsize-pack: 785\nprune-packable: 0\n"
    assert check_pack_size.pack_bytes(report) == 785 * 1024
    assert check_pack_size.main(report) == 0
    assert check_pack_size.main(report.replace("size-pack: 785", "size-pack: 7813")) == 1
    with pytest.raises(ValueError, match="size-pack"):
        check_pack_size.pack_bytes("count: 0\n")


def test_doc02_the_readme_counts_are_generated_and_a_stale_count_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Generated verification counts stay in sync and handwritten release counts fail."""
    from tools import check_repo

    collected = (
        "tests/test_a.py::test_one\ntests/test_a.py::test_two[x]\ntests/test_b.py::t\n\n3 tests"
    )
    assert check_repo.count_pytest(collected) == {"test_a.py": 2, "test_b.py": 1}
    run = {"testResults": [{"name": "E:/r/web/src/a.test.ts", "assertionResults": [{}, {}]}]}
    assert check_repo.count_vitest(run) == {"a.test.ts": 2}
    listing = (
        "Listing tests:\n  axe.spec.ts:55:1 › every route\n  layout.spec.ts:16:1 › no scroll\n"
        "  layout.spec.ts:30:1 › chart fits\nTotal: 3 tests in 2 files\n"
    )
    assert check_repo.count_playwright(listing) == {"axe.spec.ts": 1, "layout.spec.ts": 2}
    counts: check_repo.Counts = {
        "pytest": {"test_a.py": 2, "test_b.py": 1},
        "vitest": {"a.test.ts": 2},
        "playwright": {"axe.spec.ts": 1, "layout.spec.ts": 2},
        "risk_ids": 7,
    }
    block = check_repo.stats_block(counts, "2026-11-28")
    for claim in (
        "2026-11-28",
        "pytest 3",
        "Vitest 2",
        "Playwright 3",
        "7 IDs",
        "| `test_a.py` | 2 |",
    ):
        assert claim in block, claim

    shipped = (ROOT / "docs" / "VERIFICATION.md").read_text(encoding="utf-8")
    assert check_repo.STATS_START in shipped
    assert re.search(r"^readme-stats:", (ROOT / "Makefile").read_text(encoding="utf-8"), re.M)
    monkeypatch.setattr(check_repo, "ROOT", tmp_path)
    readme = tmp_path / "README.md"
    readme.write_bytes(b"# Demo\n")
    verification = tmp_path / "docs" / "VERIFICATION.md"
    verification.parent.mkdir()
    markers = f"intro\n{check_repo.STATS_START}\nold\n{check_repo.STATS_END}\n"
    verification.write_text(markers, encoding="utf-8")
    (tmp_path / "video").mkdir()
    checklist = tmp_path / "video" / "CHECKLIST.md"
    checklist.write_text("- `make check`: green\n", encoding="utf-8")
    assert check_repo.check_readme_stats(counts) == [
        "docs/VERIFICATION.md: the stats block disagrees with the collected counts "
        "(run `make readme-stats`)"
    ]
    check_repo.write_readme_stats(counts, "2026-11-28")
    expected = f"intro\n{check_repo.STATS_START}\n{block}{check_repo.STATS_END}\n"
    assert verification.read_bytes() == expected.encode()
    assert readme.read_bytes() == b"# Demo\n"
    assert check_repo.check_readme_stats(counts) == []
    assert check_repo.check_readme_stats({**counts, "risk_ids": 8}) != []
    for page in (verification, readme):
        text = page.read_text(encoding="utf-8")
        page.write_text(text + "| Testing | pytest 623 passed |\n", encoding="utf-8")
        line = len(text.splitlines()) + 1
        assert check_repo.check_readme_stats(counts) == [
            f"{page.relative_to(tmp_path).as_posix()}:{line}: "
            "hand-written test count outside the stats block: pytest 623"
        ]
        page.write_text(text, encoding="utf-8")
    checklist.write_text("- `make check`: green — 625 passed in 14.48s\n", encoding="utf-8")
    assert check_repo.check_readme_stats(counts) == [
        "video/CHECKLIST.md:1: test count (keep counts in the verification stats block): 625 passed"
    ]


def test_rel01_one_build_version_everywhere_and_a_changelog_entry_for_it() -> None:
    """REL-01: the server build (/healthz), pyproject, uv.lock, the web package and its lockfile
    all say 0.2.1, and CHANGELOG.md has a dated entry for it naming the size cleanup, the header
    fix and the README stats."""
    import tomllib

    from app import BUILD_VERSION

    assert BUILD_VERSION == "0.2.1"
    pyproject = tomllib.loads((ROOT / "pyproject.toml").read_text(encoding="utf-8"))
    assert pyproject["project"]["version"] == BUILD_VERSION
    lock = tomllib.loads((ROOT / "uv.lock").read_text(encoding="utf-8"))
    (own,) = [p for p in lock["package"] if p["name"] == pyproject["project"]["name"]]
    assert own["version"] == BUILD_VERSION
    web = json.loads((ROOT / "web" / "package.json").read_text(encoding="utf-8"))
    web_lock = json.loads((ROOT / "web" / "package-lock.json").read_text(encoding="utf-8"))
    assert web["version"] == web_lock["version"] == web_lock["packages"][""]["version"]
    assert web["version"] == BUILD_VERSION
    changelog = (ROOT / "CHANGELOG.md").read_text(encoding="utf-8")
    entry = re.search(
        r"^## 0\.2\.1 \(\d{4}-\d{2}-\d{2}\)\n(.*?)(?=^## |\Z)", changelog, re.M | re.S
    )
    assert entry, "no dated 0.2.1 entry"
    for topic in ("size", "320 px", "readme-stats"):
        assert topic in entry.group(1), topic


def test_ai03_the_readme_ai_row_states_the_live_ai_status_with_its_date() -> None:
    """The hosted AI summary agrees with the dated status and observed badge evidence."""
    readme = (ROOT / "README.md").read_text(encoding="utf-8")
    verification = (ROOT / "docs" / "VERIFICATION.md").read_text(encoding="utf-8")
    evidence = verification.split("## Live deployment evidence\n", 1)[1].split("\n## ", 1)[0]
    live = re.search(
        r"On LIVE_URL, checked (\d{1,2} [A-Z][a-z]{2} \d{4}) with `GET /v1/status`: AI is (on|off)",
        evidence,
    )
    assert live, evidence
    # The 29 Nov 2026 redeploy turned AI on (key as a deployment secret, daily cap 300 calls).
    assert (live.group(1), live.group(2)) == ("29 Nov 2026", "on")
    assert "`providerEnabled: true`" in evidence
    assert "`mode: model`" in evidence
    for badge in ("AI-written from 3 checked sources", "AI suggestion — confirm"):
        assert badge in evidence, badge
    summary = next(line for line in readme.splitlines() if line.startswith("Hosted AI "))
    assert "`mode: model`" in summary
    lines = (*readme.splitlines(), *evidence.splitlines())
    stale = [line for line in lines if re.search(r"AI off\b", line) and "LIVE" in line]
    stale += [line for line in lines if "Deployed with AI off" in line]
    live_app = next(line for line in readme.splitlines() if line.startswith("**LIVE_URL:**"))
    assert "AI off" not in live_app
    assert stale == []


def test_doc02_readme_links_resolve_and_the_live_and_video_urls_lead(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every relative link in the README and docs/ resolves offline (files, in-page
    headings and headings in a linked Markdown file), the README opens with LIVE_URL and
    VIDEO_URL, and no link points at an MP4 in the repository."""
    from tools import check_repo

    assert check_repo.check_doc_links() == []
    assert check_repo.check_readme_urls() == []
    external = check_repo.external_readme_links()
    assert "https://hawa-saathi.antideploy.app" in external
    assert any(check_repo.VIDEO_HOST.fullmatch(url) for url in external)
    assert all(url.startswith("https://") for url in external)

    monkeypatch.setattr(check_repo, "ROOT", tmp_path)
    (tmp_path / "docs" / "history").mkdir(parents=True)
    (tmp_path / "docs" / "ok.md").write_text("# Top\n\nok\n", encoding="utf-8")
    (tmp_path / "README.md").write_text(
        "# Demo\n\n**LIVE_URL:** <https://demo.example.app>\n"
        "**VIDEO_URL:** [GitHub](video/out/demo.mp4)\n\n## Set it up\n\n"
        "[ok](docs/ok.md#top) [gone](docs/gone.md) [up](#set-it-up) [lost](#nowhere)\n",
        encoding="utf-8",
    )
    (tmp_path / "docs" / "history" / "guide.md").write_text(
        "# Guide\n\n[ok](../ok.md) [gone](gone.md) [home](../../README.md#set-it-up)\n"
        "[line](../ok.md#L3) [lost](../ok.md#nope) [here](#guide)\n",
        encoding="utf-8",
    )
    assert check_repo.check_doc_links() == [
        "README.md: broken link video/out/demo.mp4",
        "README.md: broken link docs/gone.md",
        "README.md: no heading for #nowhere",
        "docs/history/guide.md: broken link gone.md",
        "docs/history/guide.md: no heading for ../ok.md#nope",
    ]
    refused = 'README.md: VIDEO_URL must be a YouTube or Drive link labelled "Demo video"'
    assert check_repo.check_readme_urls() == [
        refused,
        "README.md: links a video file in the repository: video/out/demo.mp4",
    ]
    for video_line in (
        "**VIDEO_URL:** not published yet.",
        "**VIDEO_URL:** <https://drive.google.com/file/d/abc/view>",
        "**VIDEO_URL:** [Demo video](https://example.com/demo)",
    ):
        (tmp_path / "README.md").write_text(
            f"# Demo\n\n**LIVE_URL:** <https://demo.example.app>\n\n{video_line}\n",
            encoding="utf-8",
        )
        assert check_repo.check_readme_urls() == [refused], video_line
    (tmp_path / "README.md").write_text(
        "# Demo\n\n**LIVE_URL:** <https://demo.example.app>\n\n"
        "**VIDEO_URL:** [Demo video (3:44)](https://youtu.be/abc123)\n",
        encoding="utf-8",
    )
    assert check_repo.check_readme_urls() == []
