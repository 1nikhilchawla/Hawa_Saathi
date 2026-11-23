"""HTTP API (§10.2). Every handler validates strictly and returns sanitised errors.

Order inside each handler mirrors the planner: the safety gate runs first (inside the planner
and AI tasks), then everything else. The server recomputes plans; client numbers are ignored.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from app import BUILD_VERSION
from app.adapters import TTLCache
from app.adapters.archive import load_archive
from app.adapters.cpcb import LiveObservation, fetch_cpcb_hours, station_for
from app.adapters.forecast import Forecast, assess_freshness, fetch_forecast
from app.adapters.orders import resolve_order
from app.calculators import text_slot
from app.config import Settings, registry, sources_by_id
from app.llm.tasks import AIService, AskBody, ExplainBody, NoticeBody, ProfileBody
from app.models import AIResult, Hour, Plan, PlanRequest, decimal_text
from app.planner import IST, build_plan, match_station, replay_plan

router = APIRouter()


class ApiError(HTTPException):
    """An HTTP error with a stable message ID (rendered by the app's handler)."""

    def __init__(self, status: int, message_id: str) -> None:
        """Store the status code and message ID."""
        super().__init__(status_code=status, detail=message_id)


def _depth(value: Any, level: int = 0) -> int:
    """Maximum nesting depth of decoded JSON."""
    if isinstance(value, dict):
        return max([level + 1, *(_depth(v, level + 1) for v in value.values())])
    if isinstance(value, list):
        return max([level + 1, *(_depth(v, level + 1) for v in value)])
    return level


def _longest_list(value: Any) -> int:
    """Length of the longest list anywhere in decoded JSON."""
    if isinstance(value, dict):
        return max([0, *(_longest_list(v) for v in value.values())])
    if isinstance(value, list):
        return max([len(value), *(_longest_list(v) for v in value)])
    return 0


async def read_body[M: BaseModel](request: Request, model: type[M]) -> M:
    """Read, size-check, shape-check and strictly validate a JSON body.

    Raises:
        ApiError: 413 when the stream exceeds the cap, 422 for any shape or validation error.
    """
    raw = await request.body()
    too_large = request.scope.get("state", {}).get("body_too_large")
    if too_large is not None and too_large():
        raise ApiError(413, "error.too_large")
    try:
        decoded = json.loads(raw)
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise ApiError(422, "error.invalid_json") from exc
    if _depth(decoded) > registry().int("max_depth"):
        raise ApiError(422, "error.too_deep")
    if _longest_list(decoded) > registry().int("max_list"):
        raise ApiError(422, "error.list_too_long")
    try:
        return model.model_validate_json(raw)
    except ValidationError as exc:
        raise ApiError(422, "error.invalid_shape") from exc


def partition(request: Request) -> str:
    """Private cache partition derived from the HttpOnly session cookie."""
    settings: Settings = request.app.state.settings
    sid = request.scope["state"]["session_id"]
    return hmac.new(settings.session_hmac_key, sid.encode(), hashlib.sha256).hexdigest()[:24]


def check_revision(request: Request, revision: int) -> None:
    """Reject a request whose profile revision is older than one already seen (409)."""
    seen: dict[str, int] = request.app.state.revisions
    key = partition(request)
    if revision < seen.get(key, 0):
        raise ApiError(409, "error.stale_revision")
    seen[key] = revision


def mark(request: Request, *, cache: str | None = None, outcome: str | None = None) -> None:
    """Record allowlisted log fields for this request."""
    state = request.scope["state"]
    if cache is not None:
        state["cache"] = cache
    if outcome is not None:
        state["outcome"] = outcome


def dump(model: BaseModel) -> Response:
    """Serialise a model as JSON."""
    return Response(model.model_dump_json(), media_type="application/json")


# ---------------------------------------------------------------- read endpoints


@router.get("/healthz", name="healthz")
async def healthz() -> dict[str, str]:
    """Liveness and build version."""
    return {"status": "ok", "build": BUILD_VERSION}


@router.get("/v1/replay", name="replay")
async def replay(request: Request) -> Response:
    """The public reference plan computed from the archive and the demo preset."""
    mark(request, outcome="replay")
    response = dump(replay_plan())
    response.headers["cache-control"] = "public, max-age=3600"
    return response


@router.get("/v1/sources/{source_id}", name="source")
async def source(source_id: str) -> Response:
    """One source record; unknown IDs are 404. Client URLs are never fetched."""
    record = sources_by_id().get(source_id)
    if record is None:
        raise ApiError(404, "error.unknown_source")
    return dump(record)


def _hour_rows(hours: tuple[Hour, ...]) -> list[dict[str, Any]]:
    """Archive hours as display rows (published values, never computed)."""
    rows = []
    for hour in hours:
        start = hour.start.astimezone(IST)
        end = hour.end.astimezone(IST)
        slot = text_slot(
            slot_id=f"hour.{start:%H%M}",
            value="" if hour.value is None else decimal_text(hour.value),
            display="no reading" if hour.value is None else decimal_text(hour.value),
            unit=hour.unit,
            fmt="count",
            source_id=hour.source_id,
            evidence_kind=hour.evidence_kind,
            period=f"{start:%H:%M}–{end:%H:%M}",
        )
        rows.append({"quality": hour.quality, "slot": slot.model_dump(mode="json")})
    return rows


async def live_inputs(request: Request, locality: str) -> tuple[LiveObservation, Forecast]:
    """Live observation and forecast through the shared client and TTL caches."""
    app_state = request.app.state
    now = datetime.now(UTC)
    obs_cache: TTLCache = app_state.obs_cache
    fc_cache: TTLCache = app_state.forecast_cache
    obs = obs_cache.get(locality)
    fc = fc_cache.get(locality)
    mark(request, cache="hit" if obs is not None and fc is not None else "miss")
    if obs is None:
        obs = await fetch_cpcb_hours(
            locality, now, client=app_state.client, api_key=app_state.settings.openaq_api_key
        )
        if obs.state == "ok":
            obs_cache.put(locality, obs)
    station = station_for(locality)
    if fc is None:
        if station is None:
            fc = Forecast("degraded", "unknown_station", (), None)
        else:
            fc = await fetch_forecast(
                Decimal(station["lat"]), Decimal(station["lon"]), now, client=app_state.client
            )
            if fc.state == "ok":
                fc_cache.put(locality, fc)
    return obs, fc


@router.get("/v1/conditions", name="conditions")
async def conditions(
    request: Request,
    locality: str = Query(max_length=64, pattern=r"^[a-z][a-z0-9_]*$"),
    mode: Literal["archive", "latest"] = "archive",
    as_of: date | None = None,
) -> JSONResponse:
    """Observation, forecast, freshness, order, sources and warnings for a locality."""
    station, state, jurisdiction = match_station(locality)
    if mode == "archive":
        day = as_of or date.fromisoformat("2026-11-12")
        hours = tuple(h for h in load_archive() if h.start.astimezone(IST).date() == day)
        order = resolve_order(jurisdiction, day)
        body: dict[str, Any] = {
            "mode": "archive",
            "locality": locality,
            "as_of": day.isoformat(),
            "station_state": state,
            "station": None if station is None else station.name,
            "evidence_kind": "archived observation",
            "hours": _hour_rows(hours) if state == "matched" else [],
            "order": order.model_dump(mode="json"),
            "warnings": [],
            "sources": sorted({"obs.av.nov", *order.order_ids}),
        }
        mark(request, outcome="archive")
        return JSONResponse(body)
    now = datetime.now(UTC)
    obs, fc = await live_inputs(request, locality)
    verdict = assess_freshness(obs, fc, now, state, None)
    order = resolve_order(jurisdiction, now.astimezone(IST).date(), now=now)
    body = {
        "mode": "latest",
        "locality": locality,
        "station_state": state,
        "observation": {
            "state": obs.state,
            "reason": obs.reason,
            "label": obs.label,
            "hours": _hour_rows(obs.hours[-6:]),
        },
        "forecast": {
            "state": fc.state,
            "reason": fc.reason,
            "label": fc.label,
            "attribution": fc.attribution,
            "fetched_at": None if fc.fetched_at is None else fc.fetched_at.isoformat(),
            "model_run_at": None,
        },
        "warnings": list(verdict.warnings),
        "order": order.model_dump(mode="json"),
        "sources": ["obs.live", "cams.model", *order.order_ids],
    }
    mark(request, outcome="latest")
    return JSONResponse(body)


# ---------------------------------------------------------------- plan


@router.post("/v1/plan", name="plan")
async def plan(request: Request) -> Response:
    """Deterministic plan; Latest mode ranks only when every freshness rule passes."""
    body = await read_body(request, PlanRequest)
    check_revision(request, body.profile.revision)
    if body.context.mode == "archive":
        result: Plan = build_plan(body)
    else:
        result = await latest_plan(request, body)
    mark(request, outcome=result.safety)
    return dump(result)


async def latest_plan(request: Request, body: PlanRequest) -> Plan:
    """Rank on CAMS hours only when observation, model and QA rules all agree."""
    gate_first = build_plan(body, hours=())
    if gate_first.safety != "clear":
        return gate_first
    obs, fc = await live_inputs(request, body.profile.locality)
    _station, state, _ = match_station(body.profile.locality)
    provisional = build_plan(body, hours=fc.hours)
    difference = None
    ranking = provisional.ranking
    if ranking is not None and ranking.best is not None and ranking.baseline is not None:
        difference = ranking.baseline.contact - ranking.best.contact
    verdict = assess_freshness(obs, fc, datetime.now(UTC), state, difference)
    if verdict.rankable:
        return provisional
    return build_plan(body, hours=(), hours_reason=f"latest_{verdict.warnings[0]}")


@router.post("/v1/session/reset", name="reset", status_code=204)
async def reset(request: Request) -> Response:
    """Erase this session's private AI cache entries and revision; idempotent."""
    key = partition(request)
    request.app.state.ai.cache.reset(key)
    request.app.state.revisions.pop(key, None)
    return Response(status_code=204)


# ---------------------------------------------------------------- AI


def _ai(request: Request) -> AIService:
    service: AIService = request.app.state.ai
    return service


def _ai_response(request: Request, result: AIResult) -> Response:
    mark(request, outcome=result.mode)
    return dump(result)


@router.post("/v1/ai/profile", name="ai_profile")
async def ai_profile(request: Request) -> Response:
    """Profile parsing proposal (confirmation required client-side)."""
    body = await read_body(request, ProfileBody)
    check_revision(request, body.revision)
    return _ai_response(request, await _ai(request).profile(body, partition(request)))


@router.post("/v1/ai/explain", name="ai_explain")
async def ai_explain(request: Request) -> Response:
    """Plan explanation over the server-recomputed plan."""
    body = await read_body(request, ExplainBody)
    check_revision(request, body.plan_request.profile.revision)
    return _ai_response(request, await _ai(request).explain(body, partition(request)))


@router.post("/v1/ai/ask", name="ai_ask")
async def ai_ask(request: Request) -> Response:
    """Grounded Q&A or abstention."""
    body = await read_body(request, AskBody)
    return _ai_response(request, await _ai(request).ask(body, partition(request)))


@router.post("/v1/ai/notice", name="ai_notice")
async def ai_notice(request: Request) -> Response:
    """Public RWA notice preview from approved facts."""
    body = await read_body(request, NoticeBody)
    return _ai_response(request, await _ai(request).notice(body, partition(request)))


@router.api_route(
    "/v1/{rest:path}", methods=["GET", "POST"], name="unknown_api", include_in_schema=False
)
async def unknown_api() -> Response:
    """Any other API path is a 404, so it never falls through to the static file mount.

    Raises:
        HTTPException: always, with 404 `error.not_found`.

    """
    raise HTTPException(status_code=404, detail="error.not_found")
