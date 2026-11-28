"""Repository hygiene gate.

Checks, without network access:
  * every public Python function, class and method in app/ and tools/ has a docstring;
  * every exported TypeScript function in web/src has a JSDoc block;
  * every source ID referenced by data files or app code resolves to data/sources.json;
  * every risk-map entry points at a real collected pytest test, an existing web test title,
    or a manual record heading in docs/manual-checks.md (`--require-complete` also demands
    every risk and acceptance ID);
  * no TODO/FIXME/XXX markers in authored files;
  * `web/src/fixtures/server.json` equals what the server produces today (`--write-fixtures`
    regenerates it), so UI tests never run on hand-made numbers.

Exit status 0 when all checks pass; otherwise prints each failure and exits 1.
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
KIT_FILES = {ROOT / "tools" / "check_archive.py", ROOT / "docs" / "SPEC.md"}
# Audit v3 findings fixed in round 4 (docs/FIXES_ROUND4.md); each needs a test in the risk map.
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
FINAL_IDS = ["FINAL-SIZE-01", "FINAL-SIZE-02", "FINAL-SIZE-03"]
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


def _collected_pytest_ids() -> set[str]:
    """Return node IDs that pytest actually collects."""
    result = subprocess.run(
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
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    ids = {line.strip().replace("\\", "/") for line in result.stdout.splitlines() if "::" in line}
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
    import asyncio

    sys.path.insert(0, str(ROOT))
    from datetime import date

    from app.llm.cache import AICache
    from app.llm.port import DisabledProvider
    from app.llm.tasks import AIService, AskBody, ExplainBody, NoticeBody
    from app.models import Consent, Constraint, SafetyFlags
    from app.planner import demo_request, rebuild, replay_plan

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
    request = demo_request()
    constrained, _ = rebuild(request, constraint=Constraint(kind="not_before", time="14:00"))
    _, pinned = rebuild(constrained, pin="errand")
    noon = datetime(2026, 11, 12, 7, 35, tzinfo=UTC)  # 13:05 IST: a fixed recorded hour
    service = AIService(DisabledProvider(), AICache(secret=b"fixture" * 5), clock=lambda: noon)
    no = Consent()

    async def ai() -> list[object]:
        return [
            await service.explain(ExplainBody(plan_request=request, focus="time", consent=no), "f"),
            await service.ask(
                AskBody(
                    question="Paudhe se dhuaan saaf?",
                    language="en",
                    locality="anand_vihar",
                    as_of=date(2026, 11, 12),
                    consent=no,
                    safety=safe,
                    ventilation="open",
                ),
                "f",
            ),
            await service.notice(
                NoticeBody(
                    as_of=date(2026, 11, 12),
                    locality="anand_vihar",
                    language="en",
                    consent=no,
                    safety=safe,
                    ventilation="open",
                ),
                "f",
            ),
        ]

    explain, ask, notice = asyncio.run(ai())
    doc = {
        "note": "Generated by `python tools/check_repo.py --write-fixtures` from the real server.",
        "replay": json.loads(replay_plan().model_dump_json()),
        "pinned": json.loads(pinned.model_dump_json()),
        "explain": json.loads(explain.model_dump_json()),  # type: ignore[attr-defined]
        "ask": json.loads(ask.model_dump_json()),  # type: ignore[attr-defined]
        "notice": json.loads(notice.model_dump_json()),  # type: ignore[attr-defined]
    }
    for key in ("explain", "ask", "notice"):
        doc[key]["request_id"] = "fixture"
    return json.dumps(doc, indent=1, ensure_ascii=False, sort_keys=True) + "\n"


def check_fixtures() -> list[str]:
    """Report a UI fixture that no longer matches the server."""
    if not FIXTURE.exists():
        return [f"{FIXTURE.relative_to(ROOT)} missing (run --write-fixtures)"]
    if FIXTURE.read_text(encoding="utf-8") != server_fixtures():
        return [f"{FIXTURE.relative_to(ROOT)} is stale (run --write-fixtures)"]
    return []


def main() -> int:
    """Run every check and print a summary."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--require-complete", action="store_true")
    parser.add_argument("--write-fixtures", action="store_true")
    args = parser.parse_args()
    if args.write_fixtures:
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(server_fixtures(), encoding="utf-8", newline="\n")
    problems = (
        check_docstrings()
        + check_nested_docstrings()
        + check_jsdoc()
        + check_sources()
        + check_risk_map(args.require_complete)
        + check_markers()
        + check_fixtures()
    )
    for problem in problems:
        print(problem)
    print(f"check_repo: {len(problems)} problem(s)")
    return 1 if problems else 0


if __name__ == "__main__":
    raise SystemExit(main())
