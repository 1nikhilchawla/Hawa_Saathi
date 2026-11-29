"""Repository hygiene gate.

Checks, without network access:
  * every public Python function, class and method in app/ and tools/ has a docstring;
  * every exported TypeScript function in web/src has a JSDoc block;
  * CQ-02: no Python function in app/ or tools/ is over 60 lines and no React component in
    web/src is over 250, with no exemptions;
  * every source ID referenced by data files or app code resolves to data/sources.json;
  * every risk-map entry points at a real collected pytest test, an existing web test title,
    or a manual record heading in docs/manual-checks.md (`--require-complete` also demands
    every risk and acceptance ID);
  * no TODO/FIXME/XXX markers in authored files;
  * `web/src/fixtures/server.json` equals what the server produces today (`--write-fixtures`
    regenerates it), so UI tests never run on hand-made numbers;
  * the verification stats match the collected pytest, Vitest, Playwright and risk-map counts.
    `make readme-stats` rewrites the block. Counts appear only there, relative links in the
    README and docs resolve, and the README opens with LIVE_URL and VIDEO_URL.

Exit status 0 when all checks pass; otherwise prints each failure and exits 1.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import shlex
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, TypedDict

ROOT = Path(__file__).resolve().parents[1]
KIT_FILES = {ROOT / "tools" / "check_archive.py", ROOT / "docs/history/ORIGINAL_SPEC.md"}
# Findings in docs/history/FIXES_ROUND4.md each need a test in the risk map.
ROUND4_IDS = [
    "SEC-01",
    "SEC-02",
    "SEC-03",
    "ALIGN-03",
    "ALIGN-04",
    "TEST-01",
    "ALIGN-01",
    "A-2",
    "ALIGN-02",
    "CODE-01",
    "U-1",
    "A11Y-01",
    "A11Y-02",
    "A11Y-03",
    "U-5",
    "LOW-01",
    "EFF-01",
    "LOW-05",
    "EFF-02",
    "CODE-02",
    "LOW-02",
    "Q-3",
    "Q-4",
    "LOW-04",
    "V-2",
    "DEPLOY-01",
    "C-2",
    "AI-01",
    "PERF-01",
    "PERF-02",
    "DATA-01",
    "DOC-01",
    "HYG-01",
    "VIDEO-01",
]
# Final-audit findings (reports/EVALUATION_FINAL.md), prefixed because round 4 reused some IDs.
FINAL_IDS = [
    "FINAL-SIZE-01",
    "FINAL-SIZE-02",
    "FINAL-SIZE-03",
    "FINAL-DOC-02",
    "FINAL-A11Y-03",
    "FINAL-AI-03",
    "FINAL-REL-01",
]
REQUIRED_IDS = (
    [f"R{i:02d}" for i in range(1, 37)]
    + [f"D0{i}" for i in range(1, 4)]
    + [f"C0{i}" for i in range(1, 7)]
    + [f"S0{i}" for i in range(1, 10)]
    + [f"A{i:02d}" for i in range(1, 12)]
    + ["E01", "E02"]
    + [f"L0{i}" for i in range(1, 6)]
    + [f"F0{i}" for i in range(6, 10)]
    + ROUND4_IDS
    + FINAL_IDS
)
MARKER = re.compile(r"\b(TODO|FIXME|XXX)\b")


def _python_files() -> list[Path]:
    """Return authored Python files under app/ and tools/."""
    files = sorted((ROOT / "app").rglob("*.py")) + sorted((ROOT / "tools").glob("*.py"))
    return [f for f in files if f not in KIT_FILES]


def check_docstrings() -> list[str]:
    """Report public Python definitions without a docstring."""
    problems: list[str] = []
    for path in _python_files():
        tree = ast.parse(path.read_text(encoding="utf-8"))
        rel = path.relative_to(ROOT)
        if ast.get_docstring(tree) is None:
            problems.append(f"{rel}: module docstring missing")
        for node in tree.body:
            problems.extend(_node_docstrings(node, rel))
    return problems


def check_nested_docstrings() -> list[str]:
    """Report functions nested inside functions in `app/` (closures, handlers) with no docstring."""
    problems: list[str] = []
    for path in sorted((ROOT / "app").rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        rel = path.relative_to(ROOT)
        for outer in ast.walk(tree):
            if not isinstance(outer, ast.FunctionDef | ast.AsyncFunctionDef):
                continue
            for inner in ast.walk(outer):
                if inner is outer or not isinstance(inner, ast.FunctionDef | ast.AsyncFunctionDef):
                    continue
                if ast.get_docstring(inner) is None:
                    problems.append(f"{rel}:{inner.lineno}: nested {inner.name} has no docstring")
    return sorted(set(problems))


def _node_docstrings(node: ast.stmt, rel: Path) -> list[str]:
    """Check one top-level definition and, for classes, its public methods."""
    problems: list[str] = []
    if not isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
        return problems
    if node.name.startswith("_"):
        return problems
    if ast.get_docstring(node) is None:
        problems.append(f"{rel}:{node.lineno}: {node.name} has no docstring")
    if isinstance(node, ast.ClassDef):
        for item in node.body:
            if not isinstance(item, ast.FunctionDef | ast.AsyncFunctionDef):
                continue
            if not item.name.startswith("_") and ast.get_docstring(item) is None:
                problems.append(f"{rel}:{item.lineno}: {node.name}.{item.name} has no docstring")
    return problems


EXPORT = re.compile(r"^export\s+(?:default\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+)\s*=)")


def check_jsdoc() -> list[str]:
    """Report exported TS functions in web/src that lack a preceding JSDoc block."""
    problems: list[str] = []
    src = ROOT / "web" / "src"
    if not src.exists():
        return problems
    for path in sorted(src.rglob("*.ts*")):
        if path.name.endswith((".test.tsx", ".test.ts", ".d.ts")):
            continue
        lines = path.read_text(encoding="utf-8").splitlines()
        for index, line in enumerate(lines):
            if not EXPORT.match(line):
                continue
            prev = index - 1
            while prev >= 0 and not lines[prev].strip():
                prev -= 1
            if prev < 0 or not lines[prev].strip().endswith("*/"):
                problems.append(f"{path.relative_to(ROOT)}:{index + 1}: export lacks JSDoc")
    return problems


MAX_FUNCTION_LINES = 60
MAX_COMPONENT_LINES = 250
COMPONENT = re.compile(r"^(?:export\s+)?(?:default\s+)?function\s+([A-Z]\w*)\s*\(")


def _function_sizes(path: Path) -> list[tuple[str, int, int]]:
    """(qualified name, first line, line count) of every function and method in a Python file."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    prefix: dict[ast.AST, str] = {tree: ""}
    sizes: list[tuple[str, int, int]] = []
    for parent in ast.walk(tree):
        for child in ast.iter_child_nodes(parent):
            prefix[child] = prefix[parent]
            if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
                prefix[child] = f"{prefix[parent]}{child.name}."
            if isinstance(child, ast.FunctionDef | ast.AsyncFunctionDef):
                end = child.end_lineno or child.lineno
                sizes.append((prefix[child][:-1], child.lineno, end - child.lineno + 1))
    return sorted(sizes, key=lambda size: size[1])


def _component_sizes(path: Path) -> list[tuple[str, int, int]]:
    """(name, first line, line count) of every top-level function component in a .tsx file.

    Prettier closes a top-level function with `}` alone in column 0, which ends the component.
    """
    lines = path.read_text(encoding="utf-8").splitlines()
    sizes: list[tuple[str, int, int]] = []
    for index, line in enumerate(lines):
        match = COMPONENT.match(line)
        if match:
            end = next((j for j in range(index, len(lines)) if lines[j] == "}"), len(lines) - 1)
            sizes.append((match.group(1), index + 1, end - index + 1))
    return sizes


def check_sizes() -> list[str]:
    """CQ-02: report a Python function over 60 lines or a React component over 250 lines."""
    problems: list[str] = []
    for path in _python_files():
        rel = path.relative_to(ROOT).as_posix()
        for name, line, size in _function_sizes(path):
            if size > MAX_FUNCTION_LINES:
                problems.append(
                    f"{rel}:{line}: {name} is {size} lines (limit {MAX_FUNCTION_LINES})"
                )
    src = ROOT / "web" / "src"
    for path in sorted(src.rglob("*.tsx")) if src.exists() else []:
        if path.name.endswith(".test.tsx"):
            continue
        rel = path.relative_to(ROOT).as_posix()
        for name, line, size in _component_sizes(path):
            if size > MAX_COMPONENT_LINES:
                problems.append(
                    f"{rel}:{line}: component {name} is {size} lines (limit {MAX_COMPONENT_LINES})"
                )
    return problems


def _load(path: str) -> dict[str, list[dict[str, str]]]:
    """Read a JSON object from the repository.

    Raises:
        TypeError: if the document is not a JSON object.
    """
    doc = json.loads((ROOT / path).read_text(encoding="utf-8"))
    if not isinstance(doc, dict):
        raise TypeError(f"{path} must hold a JSON object")
    return doc


SOURCE_LITERAL = re.compile(r"""source_id\s*=\s*["']([a-z][\w.\-]*)["']""")


def check_sources() -> list[str]:
    """Report referenced source IDs that do not resolve in data/sources.json."""
    sources = _load("data/sources.json")
    known = {s["id"] for s in sources["sources"]}
    refs: list[tuple[str, str]] = []
    constants = _load("config/constants.json")
    refs += [("config/constants.json", e["source_id"]) for e in constants["entries"]]
    for name, key in (("data/orders.json", "orders"), ("data/passages.json", "passages")):
        if (ROOT / name).exists():
            doc = _load(name)
            refs += [(name, r["source_id"]) for r in doc[key]]
    demo = _load("data/demo.json")
    refs.append(("data/demo.json", str(demo["source_id"])))
    for path in _python_files():
        for match in SOURCE_LITERAL.finditer(path.read_text(encoding="utf-8")):
            refs.append((str(path.relative_to(ROOT)), match.group(1)))
    return [f"{where}: unknown source_id {sid}" for where, sid in refs if sid not in known]


class _ToolError(RuntimeError):
    """A test tool exited unsuccessfully."""


def _run_tool(command: list[str], cwd: Path) -> str:
    """Return stdout from a successful local test tool, or report its failure."""
    result = subprocess.run(  # noqa: S603  # Fixed local test tool arguments.
        command,
        cwd=cwd,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        check=False,
    )
    if result.returncode:
        stderr = "\n".join(result.stderr.splitlines()[-20:])
        raise _ToolError(f"{shlex.join(command)} exited {result.returncode}\n{stderr}")
    return result.stdout


def _pytest_collect_output() -> str:
    """Return pytest's collected node IDs, one per line."""
    return _run_tool(
        [
            sys.executable,
            "-m",
            "pytest",
            "--collect-only",
            "-q",
            "-o",
            "addopts=",
            "-p",
            "no:cacheprovider",
        ],
        ROOT,
    )


def _collected_pytest_ids() -> set[str]:
    """Return node IDs that pytest actually collects."""
    lines = _pytest_collect_output().splitlines()
    ids = {line.strip().replace("\\", "/") for line in lines if "::" in line}
    return {i.split("[")[0] for i in ids} | ids


def _manual_headings() -> set[str]:
    path = ROOT / "docs" / "manual-checks.md"
    if not path.exists():
        return set()
    text = path.read_text(encoding="utf-8")
    return {m.group(1).strip() for m in re.finditer(r"^#+\s+(.+)$", text, re.MULTILINE)}


def check_risk_map(require_complete: bool) -> list[str]:
    """Report risk-map targets that do not exist, and (optionally) unmapped IDs."""
    path = ROOT / "tests" / "risk_map.json"
    risk = json.loads(path.read_text(encoding="utf-8"))
    collected = _collected_pytest_ids()
    headings = _manual_headings()
    problems: list[str] = []
    for rid, entry in risk["map"].items():
        targets = entry.get("tests", [])
        manual = entry.get("manual")
        if not targets and not manual:
            problems.append(f"risk_map {rid}: no test and no manual record")
        for target in targets:
            if target.startswith("tests/"):
                if target not in collected:
                    problems.append(f"risk_map {rid}: pytest node not collected: {target}")
            elif target.startswith("web/"):
                file_part, _, title = target.partition("::")
                file_path = ROOT / file_part
                body = file_path.read_text("utf-8") if file_path.exists() else ""
                if f'"{title}"' not in body and f"'{title}'" not in body:
                    problems.append(f"risk_map {rid}: web test not found: {target}")
            else:
                problems.append(f"risk_map {rid}: unknown target kind {target}")
        if manual and manual not in headings:
            problems.append(f"risk_map {rid}: manual heading missing: {manual}")
    if require_complete:
        problems += [f"risk_map: {rid} unmapped" for rid in REQUIRED_IDS if rid not in risk["map"]]
    return problems


def check_markers() -> list[str]:
    """Report TODO/FIXME/XXX markers in authored files."""
    problems: list[str] = []
    roots = ["app", "tools", "tests", "web/src", "web/e2e", "data", "config", "docs"]
    for base in roots:
        folder = ROOT / base
        if not folder.exists():
            continue
        for path in folder.rglob("*"):
            if path.is_dir() or path in KIT_FILES or path.suffix in {".csv", ".pyc"}:
                continue
            if path.name == "check_repo.py":
                continue
            try:
                text = path.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            for number, line in enumerate(text.splitlines(), start=1):
                if MARKER.search(line):
                    problems.append(f"{path.relative_to(ROOT)}:{number}: work marker")
    return problems


FIXTURE = ROOT / "web" / "src" / "fixtures" / "server.json"


def server_fixtures() -> str:
    """Serialise real server outputs used by the UI tests (request IDs normalised)."""
    sys.path.insert(0, str(ROOT))
    from app.models import Constraint
    from app.planner import demo_request, rebuild, replay_plan

    request = demo_request()
    constrained, _ = rebuild(request, constraint=Constraint(kind="not_before", time="14:00"))
    _, pinned = rebuild(constrained, pin="errand")
    doc = {
        "note": "Generated by `python tools/check_repo.py --write-fixtures` from the real server.",
        "replay": json.loads(replay_plan().model_dump_json()),
        "pinned": json.loads(pinned.model_dump_json()),
    }
    for key, answer in _ai_answers(request).items():
        doc[key] = {**json.loads(answer.model_dump_json()), "request_id": "fixture"}
    return json.dumps(doc, indent=1, ensure_ascii=False, sort_keys=True) + "\n"


def _ai_answers(request: Any) -> dict[str, Any]:
    """The explain, ask and notice answers with AI off, at a fixed recorded hour, in that order."""
    import asyncio
    from datetime import date

    from app.llm.cache import AICache
    from app.llm.port import DisabledProvider
    from app.llm.tasks import AIService, AskBody, ExplainBody, NoticeBody
    from app.models import Consent, SafetyFlags

    safe = SafetyFlags(
        burning_now="none",
        suspected_co=False,
        severe_breathlessness=False,
        chest_pain="none",
        blue_lips=False,
        child_distress=False,
        child_fast_at_rest=False,
        new_breathlessness=False,
    )
    noon = datetime(2026, 11, 12, 7, 35, tzinfo=UTC)  # 13:05 IST: a fixed recorded hour
    service = AIService(DisabledProvider(), AICache(secret=b"fixture" * 5), clock=lambda: noon)
    no = Consent()
    place: dict[str, Any] = {
        "as_of": date(2026, 11, 12),
        "locality": "anand_vihar",
        "language": "en",
        "consent": no,
        "safety": safe,
        "ventilation": "open",
    }

    async def answers() -> dict[str, Any]:
        return {
            "explain": await service.explain(
                ExplainBody(plan_request=request, focus="time", consent=no), "f"
            ),
            "ask": await service.ask(AskBody(question="Paudhe se dhuaan saaf?", **place), "f"),
            "notice": await service.notice(NoticeBody(**place), "f"),
        }

    return asyncio.run(answers())


def check_fixtures() -> list[str]:
    """Report a UI fixture that no longer matches the server."""
    if not FIXTURE.exists():
        return [f"{FIXTURE.relative_to(ROOT)} missing (run --write-fixtures)"]
    if FIXTURE.read_text(encoding="utf-8") != server_fixtures():
        return [f"{FIXTURE.relative_to(ROOT)} is stale (run --write-fixtures)"]
    return []


# ---------------------------------------------------------------- Documentation checks

STATS_DOC = "docs/VERIFICATION.md"
STATS_START = "<!-- stats:start (written by `make readme-stats`; do not edit by hand) -->"
STATS_END = "<!-- stats:end -->"
README_LINK = re.compile(r"\]\(([^)\s]+)\)")
README_AUTOLINK = re.compile(r"<(https?://[^>\s]+)>")
HAND_COUNT = re.compile(r"\b(?:pytest|Vitest|Playwright) \d+\b|\brisk map of \d+\b")
CHECKLIST_COUNT = re.compile(r"\b\d+ passed\b")
VIDEO_HOST = re.compile(r"https://(?:www\.)?(?:youtube\.com|youtu\.be|drive\.google\.com)/\S+")
MEDIA_SUFFIXES = (".mp4", ".mov", ".webm", ".wav", ".mp3", ".mkv")


class Counts(TypedDict):
    """Tests per file for each suite, and the number of risk-map IDs."""

    pytest: dict[str, int]
    vitest: dict[str, int]
    playwright: dict[str, int]
    risk_ids: int


def count_pytest(collected: str) -> dict[str, int]:
    """Collected pytest items per test file, from `pytest --collect-only -q` output."""
    files = [
        line.strip().replace("\\", "/").split("::")[0].rsplit("/", 1)[-1]
        for line in collected.splitlines()
        if "::" in line
    ]
    return dict(Counter(files))


def count_vitest(report: dict[str, object]) -> dict[str, int]:
    """Vitest tests per file, from its JSON reporter (`.each` cases counted one by one)."""
    results = report["testResults"]
    if not isinstance(results, list):
        raise TypeError("the Vitest JSON report has no testResults list")
    return {
        str(r["name"]).replace("\\", "/").rsplit("/", 1)[-1]: len(r["assertionResults"])
        for r in results
    }


def count_playwright(listing: str) -> dict[str, int]:
    """Playwright tests per spec file, from `playwright test --list` output."""
    line = re.compile(r"^\s+(?:\[[^\]]+\] › )?([\w.-]+\.spec\.ts):\d+:\d+ › ", re.MULTILINE)
    return dict(Counter(line.findall(listing)))


def _node_tool(*args: str) -> str:
    """Run a Node tool from web/node_modules (fixed arguments only) and return its stdout."""
    node = shutil.which("node")
    if node is None:
        raise RuntimeError("node is not on PATH (needed to count Vitest and Playwright tests)")
    return _run_tool([node, *args], ROOT / "web")


def collect_counts() -> Counts:
    """Count every suite the way it runs: pytest collection, a Vitest run, a Playwright list."""
    with tempfile.TemporaryDirectory() as folder:
        out = Path(folder) / "vitest.json"
        vitest = "node_modules/vitest/vitest.mjs"
        _node_tool(vitest, "run", "--reporter=json", f"--outputFile={out}")
        report = json.loads(out.read_text(encoding="utf-8"))
    listing = _node_tool("node_modules/@playwright/test/cli.js", "test", "--list")
    risk = json.loads((ROOT / "tests" / "risk_map.json").read_text(encoding="utf-8"))
    return {
        "pytest": count_pytest(_pytest_collect_output()),
        "vitest": count_vitest(report),
        "playwright": count_playwright(listing),
        "risk_ids": len(risk["map"]),
    }


def stats_block(counts: Counts, day: str) -> str:
    """The verification stats block body: totals, then one row per test file."""
    suites = (
        ("pytest", "collected", counts["pytest"]),
        ("Vitest", "run", counts["vitest"]),
        ("Playwright", "listed", counts["playwright"]),
    )
    pytest_total, vitest_total, playwright_total = (
        f"**{name} {sum(files.values())}** {how}" for name, how, files in suites
    )
    rows = [
        f"| {name} | `{file}` | {n} |"
        for name, _, files in suites
        for file, n in sorted(files.items(), key=lambda item: (-item[1], item[0]))
    ]
    return (
        f"Counted on {day} by `make readme-stats`: {pytest_total}, {vitest_total},\n"
        f"{playwright_total}; the risk map in [`tests/risk_map.json`](../tests/risk_map.json)"
        f" holds **{counts['risk_ids']} IDs**.\n\n"
        "| Suite | File | Tests |\n|---|---|---:|\n" + "\n".join(rows) + "\n"
    )


def write_readme_stats(counts: Counts, day: str) -> None:
    """Rewrite the marked stats block in the verification page."""
    path = ROOT / STATS_DOC
    text = path.read_text(encoding="utf-8")
    head, rest = text.split(STATS_START + "\n", 1)
    _old, tail = rest.split(STATS_END, 1)
    block = stats_block(counts, day)
    path.write_text(
        f"{head}{STATS_START}\n{block}{STATS_END}{tail}", encoding="utf-8", newline="\n"
    )


def check_readme_stats(counts: Counts | None = None) -> list[str]:
    """Check generated counts and reject handwritten copies in release documentation."""
    text = (ROOT / STATS_DOC).read_text(encoding="utf-8")
    if STATS_START + "\n" not in text or STATS_END not in text:
        return [f"{STATS_DOC}: no stats block (add the markers, then run `make readme-stats`)"]
    current = text.split(STATS_START + "\n", 1)[1].split(STATS_END, 1)[0]
    day = re.search(r"^Counted on (\d{4}-\d{2}-\d{2}) ", current)
    problems = []
    if day is None or stats_block(counts or collect_counts(), day.group(1)) != current:
        problems.append(
            f"{STATS_DOC}: the stats block disagrees with the collected counts "
            "(run `make readme-stats`)"
        )
    pages = {STATS_DOC: text, "README.md": (ROOT / "README.md").read_text(encoding="utf-8")}
    for path, body in pages.items():
        inside = False
        for number, line in enumerate(body.splitlines(), 1):
            if path == STATS_DOC and line in (STATS_START, STATS_END):
                inside = line == STATS_START
                continue
            for match in [] if inside else HAND_COUNT.finditer(line):
                problems.append(
                    f"{path}:{number}: hand-written test count outside the stats block: "
                    f"{match.group(0)}"
                )
    checklist = ROOT / "video" / "CHECKLIST.md"
    lines = checklist.read_text(encoding="utf-8").splitlines() if checklist.exists() else []
    for number, line in enumerate(lines, 1):
        for match in CHECKLIST_COUNT.finditer(line):
            problems.append(
                f"video/CHECKLIST.md:{number}: test count (keep counts in the verification stats "
                f"block): {match.group(0)}"
            )
    return problems


def _heading_slug(heading: str) -> str:
    """GitHub's anchor for a heading: lower case, punctuation dropped, spaces to hyphens."""
    return re.sub(r"[^\w\- ]", "", heading.strip().lower()).replace(" ", "-")


def _headings(path: Path) -> set[str]:
    """Anchors of every Markdown heading in `path`."""
    text = path.read_text(encoding="utf-8")
    return {_heading_slug(h) for h in re.findall(r"^#+\s+(.+)$", text, re.MULTILINE)}


def check_doc_links() -> list[str]:
    """Every relative link in the README and Markdown under docs/ resolves offline.

    The linked file must exist, and an anchor must name a heading in that page or in the linked
    Markdown file (GitHub `#L12` line anchors are not checked).
    """
    docs = [ROOT / "README.md", *sorted((ROOT / "docs").rglob("*.md"))]
    problems = []
    for doc in docs:
        where = doc.relative_to(ROOT).as_posix()
        for target in dict.fromkeys(README_LINK.findall(doc.read_text(encoding="utf-8"))):
            if target.startswith(("http://", "https://", "mailto:")):
                continue
            path, _, anchor = target.partition("#")
            linked = doc.parent / path if path else doc
            line_anchor = re.fullmatch(r"L\d+(-L\d+)?", anchor) is not None
            if not linked.exists():
                problems.append(f"{where}: broken link {path}")
            elif (
                anchor
                and linked.suffix == ".md"
                and not line_anchor
                and anchor not in _headings(linked)
            ):
                problems.append(f"{where}: no heading for {target}")
    return problems


def external_readme_links() -> list[str]:
    """The README's web links, for a manual 2xx check (no network access here)."""
    text = (ROOT / "README.md").read_text(encoding="utf-8")
    links = [t for t in README_LINK.findall(text) if t.startswith(("http://", "https://"))]
    return sorted(set(links) | set(README_AUTOLINK.findall(text)))


def check_readme_urls() -> list[str]:
    """The README opens with LIVE_URL and VIDEO_URL and links no video file."""
    text = (ROOT / "README.md").read_text(encoding="utf-8")
    top = text.splitlines()[:8]
    live = next((line for line in top if line.startswith("**LIVE_URL:**")), "")
    video = next((line for line in top if line.startswith("**VIDEO_URL:**")), "")
    problems = []
    if not README_AUTOLINK.search(live) or "https://" not in live:
        problems.append("README.md: LIVE_URL (an https link) must open the README")
    labelled = re.search(r"\[Demo video[^\]]*\]\((" + VIDEO_HOST.pattern + r")\)", video)
    if labelled is None:
        problems.append(
            'README.md: VIDEO_URL must be a YouTube or Drive link labelled "Demo video"'
        )
    for target in dict.fromkeys(README_LINK.findall(text)):
        if target.split("#")[0].split("?")[0].lower().endswith(MEDIA_SUFFIXES):
            problems.append(f"README.md: links a video file in the repository: {target}")
    return problems


def main() -> int:
    """Run every check and print a summary."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--require-complete", action="store_true")
    parser.add_argument("--write-fixtures", action="store_true")
    parser.add_argument("--write-readme-stats", action="store_true")
    args = parser.parse_args()
    if args.write_fixtures:
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(server_fixtures(), encoding="utf-8", newline="\n")
    try:
        counts = collect_counts()
        risk_problems = check_risk_map(args.require_complete)
    except _ToolError as exc:
        print(exc)
        print("check_repo: 1 problem(s)")
        return 1
    if args.write_readme_stats:
        write_readme_stats(counts, datetime.now(UTC).astimezone().date().isoformat())
    problems = (
        check_docstrings()
        + check_nested_docstrings()
        + check_jsdoc()
        + check_sizes()
        + check_sources()
        + risk_problems
        + check_markers()
        + check_fixtures()
        + check_readme_stats(counts)
        + check_doc_links()
        + check_readme_urls()
    )
    for problem in problems:
        print(problem)
    print(f"check_repo: {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
