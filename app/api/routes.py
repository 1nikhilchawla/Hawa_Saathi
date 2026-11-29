"""HTTP API (§10.2). Every handler validates strictly and returns sanitised errors.

Order inside each handler mirrors the planner: the safety gate runs first (inside the planner
and AI tasks), then everything else. The server recomputes plans; client numbers are ignored.
"""

from __future__ import annotations

import hashlib
import hmac
import json
from datetime import UTC, date, datetime
from typing import Any, Literal

from fastapi import APIRouter, HTTPException, Query, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ValidationError

from app import BUILD_VERSION
from app.adapters import TTLCache
from app.adapters.archive import load_archive
from app.adapters.cpcb import LiveObservation, fetch_cpcb_hours
from app.adapters.forecast import Forecast, assess_freshness, fetch_forecast
from app.adapters.orders import resolve_order
from app.calculators import text_slot
from app.conditions import (
    archive_hero,
    distance_slot,
    greeting_for,
    live_hero,
    localities,
    locality,
    now_for,
    regional_block,
)
from app.config import Settings, load_json, registry, sources_by_id
from app.llm.port import Task
from app.llm.render import blocked_result
from app.llm.tasks import AIBody, AIService, AskBody, ExplainBody, NoticeBody, ProfileBody
from app.models import AIResult, Hour, Plan, PlanRequest, Station, decimal_text
from app.planner import IST, build_plan, demo_request, match_station, replay_plan
from app.safety.gate import assess_safety

router = APIRouter()


class ApiError(HTTPException):
    """An HTTP error with a stable message ID (rendered by the app's handler)."""

    def __init__(self, status: int, message_id: str, retry_after: int | None = None) -> None:
        """Store the status code, message ID and, for 429, the Retry-After seconds."""
        headers = None if retry_after is None else {"retry-after": str(retry_after)}
        super().__init__(status_code=status, detail=message_id, headers=headers)


def deferred_limit(request: Request) -> int | None:
    """Retry-After seconds when the controls deferred a rate limit to the safety gate."""
    retry: int | None = request.scope["state"].get("rate_limited")
    return retry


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
    """The public reference plan, plus the request it was built from (EFF-02).

    `request` is the example household's `PlanRequest`, so a client can reproduce, re-plan or
    resubmit the replayed day through `POST /v1/plan`.
    """
    mark(request, outcome="replay")
    body = {
        **replay_plan().model_dump(mode="json"),
        "request": demo_request().model_dump(mode="json"),
    }
    response = Response(json.dumps(body, ensure_ascii=False), media_type="application/json")
    response.headers["cache-control"] = "public, max-age=3600"
    return response


@router.get("/v1/status", name="status")
async def status(request: Request) -> dict[str, Any]:
    """Whether model wording is on, which provider and model, and whether live readings are on.

    Names only: no key, key prefix or spend figure is ever returned.
    """
    settings: Settings = request.app.state.settings
    enabled = settings.paid_ai_ready()
    return {
        "providerEnabled": enabled,
        "provider": settings.llm_provider,
        "model": settings.model_id,
        "mode": "model" if enabled else "template",
        "liveStation": settings.openaq_api_key is not None,
        # G-3: how the most recent real provider call ended, so a fallback is never silent.
        "lastProvider": last.as_dict() if (last := request.app.state.ai.last_provider) else None,
    }


@router.get("/v1/sources", name="sources")
async def sources() -> Response:
    """Every source record, the archive provenance and the locality-coordinate record."""
    provenance = load_json("provenance.json")
    stations = load_json("stations.json")
    missing = [
        (datetime.fromisoformat(start), datetime.fromisoformat(end))
        for start, end in provenance["missing"]  # type: ignore[attr-defined]
    ]
    body = {
        "sources": [record.model_dump(mode="json") for record in sources_by_id().values()],
        "archive": provenance,
        "archive_missing": [f"{s:%H:%M}–{e:%H:%M} IST, {s:%d %b %Y}" for s, e in missing],
        "localities": {
            "items": [
                {"id": loc.id, "label_en": loc.label_en, "label_hi": loc.label_hi}
                for loc in localities()
            ],
            "coordinates": stations["locality_coordinates"],
        },
    }
    response = Response(json.dumps(body), media_type="application/json")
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


async def live_inputs(request: Request, locality_id: str) -> tuple[LiveObservation, Forecast]:
    """Live observation and the regional model through the shared client and TTL caches.

    The station feed needs an OpenAQ key and a station with data near the locality; the regional
    model needs neither and is fetched at the locality's own coordinates.
    """
    app_state = request.app.state
    now = datetime.now(UTC)
    obs_cache: TTLCache = app_state.obs_cache
    fc_cache: TTLCache = app_state.forecast_cache
    obs = obs_cache.get(locality_id)
    fc = fc_cache.get(locality_id)
    # EFF-01: per source, so a warm forecast reads as a hit even when the observation cannot be
    # cached (no OpenAQ key); also sent to the client as the x-cache header.
    state = {"forecast": fc is not None, "observation": obs is not None}
    mark(request, cache=",".join(f"{k}={'hit' if v else 'miss'}" for k, v in state.items()))
    if obs is None:
        obs = await fetch_cpcb_hours(
            locality_id, now, client=app_state.client, api_key=app_state.settings.openaq_api_key
        )
        if obs.state == "ok":
            obs_cache.put(locality_id, obs)
    if fc is None:
        place = locality(locality_id)
        if place is None or place.lat is None or place.lon is None:
            fc = Forecast("degraded", "unknown_station", (), None)
        else:
            fc = await fetch_forecast(place.lat, place.lon, now, client=app_state.client)
            if fc.state == "ok":
                fc_cache.put(locality_id, fc)
    return obs, fc


@router.get("/v1/conditions", name="conditions")
async def conditions(
    request: Request,
    locality: str = Query(max_length=64, pattern=r"^[a-z][a-z0-9_]*$"),
    mode: Literal["archive", "latest"] = "archive",
    as_of: date | None = None,
) -> JSONResponse:
    """Greeting, station hero, regional model card, order, sources and warnings for a locality.

    Station readings and the regional model stay in separate blocks. In archive mode the model
    never ranks; in Latest mode it may rank only when every freshness rule passes.
    """
    station, state, jurisdiction = match_station(locality)
    now = now_for(request.app.state.settings.replay_clock, IST)
    obs, fc = await live_inputs(request, locality)
    common = _conditions_common(request, locality, station, state, now)
    if mode == "archive":
        body = _archive_conditions(state, jurisdiction, as_of, now, fc)
    else:
        body = _latest_conditions(state, jurisdiction, now, obs, fc)
    mark(request, outcome=mode)
    return JSONResponse({**common, **body})


def _conditions_common(
    request: Request, locality: str, station: Station | None, state: str, now: datetime
) -> dict[str, Any]:
    """The greeting and station fields both modes share."""
    return {
        "locality": locality,
        "greeting": greeting_for(now.astimezone(IST)),
        "station_state": state,
        "station": None if station is None else station.name,
        # Shown only when the station is not at the locality itself.
        "station_distance": None
        if station is None or station.distance_km == 0
        else distance_slot(station.distance_km).model_dump(mode="json"),
        "live_feed": request.app.state.settings.openaq_api_key is not None,
    }


def _archive_conditions(
    state: str, jurisdiction: str, as_of: date | None, now: datetime, fc: Forecast
) -> dict[str, Any]:
    """Archive mode: the recorded day's hours and hero; the regional model never ranks."""
    day = as_of or date.fromisoformat(str(load_json("demo.json")["archive_date"]))
    hours = tuple(h for h in load_archive() if h.start.astimezone(IST).date() == day)
    matched = hours if state == "matched" else ()
    order = resolve_order(jurisdiction, day)
    return {
        "mode": "archive",
        "as_of": day.isoformat(),
        "evidence_kind": "archived observation",
        "hours": _hour_rows(matched),
        "hero": archive_hero(matched, day, now.astimezone(IST), IST) if matched else None,
        "regional": regional_block(fc, now, IST, rank_eligible=False, rank_reason="archive_mode"),
        "order": order.model_dump(mode="json"),
        "warnings": [],
        "sources": sorted({"obs.av.nov", "cams.model", *order.order_ids}),
    }


def _latest_conditions(
    state: str, jurisdiction: str, now: datetime, obs: LiveObservation, fc: Forecast
) -> dict[str, Any]:
    """Latest mode: the live feed and the regional model, ranked only when every rule passes."""
    verdict = assess_freshness(obs, fc, now, state, None)
    order = resolve_order(jurisdiction, now.astimezone(IST).date(), now=now)
    return {
        "mode": "latest",
        "observation": {
            "state": obs.state,
            "reason": obs.reason,
            "label": obs.label,
            "hours": _hour_rows(obs.hours[-6:]),
        },
        "hero": live_hero(obs, now, IST) if state == "matched" else None,
        "regional": regional_block(
            fc,
            now,
            IST,
            rank_eligible=verdict.rankable,
            rank_reason=verdict.warnings[0] if verdict.warnings else None,
        ),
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


# ---------------------------------------------------------------- plan


@router.post("/v1/plan", name="plan")
async def plan(request: Request) -> Response:
    """Deterministic plan; Latest mode ranks only when every freshness rule passes."""
    body = await read_body(request, PlanRequest)
    retry = deferred_limit(request)
    if retry is not None:
        # Rate-limited: the safety gate still runs first, so a household in danger gets help.
        profile = body.profile
        if assess_safety(profile.safety, "", profile.ventilation).state == "clear":
            raise ApiError(429, "error.rate_limited", retry)
        return dump(build_plan(body))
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


def _screened_when_limited(request: Request, task: Task, body: AIBody) -> Response | None:
    """When rate-limited, return help for a body the safety gate blocks, else raise 429.

    Returns None when the request is not limited, so the task runs normally. A limited request
    never reaches the provider.

    Raises:
        ApiError: 429 `error.rate_limited` with Retry-After when the gate is clear.
    """
    retry = deferred_limit(request)
    if retry is None:
        return None
    gate = _ai(request).screen(body)
    if gate.state == "clear":
        raise ApiError(429, "error.rate_limited", retry)
    return _ai_response(request, blocked_result(task, gate))


@router.post("/v1/ai/profile", name="ai_profile")
async def ai_profile(request: Request) -> Response:
    """Profile parsing proposal (confirmation required client-side)."""
    body = await read_body(request, ProfileBody)
    limited = _screened_when_limited(request, Task.PROFILE, body)
    if limited is not None:
        return limited
    check_revision(request, body.revision)
    return _ai_response(request, await _ai(request).profile(body, partition(request)))


@router.post("/v1/ai/explain", name="ai_explain")
async def ai_explain(request: Request) -> Response:
    """Plan explanation over the server-recomputed plan."""
    body = await read_body(request, ExplainBody)
    limited = _screened_when_limited(request, Task.EXPLAIN, body)
    if limited is not None:
        return limited
    check_revision(request, body.plan_request.profile.revision)
    return _ai_response(request, await _ai(request).explain(body, partition(request)))


@router.post("/v1/ai/ask", name="ai_ask")
async def ai_ask(request: Request) -> Response:
    """Grounded Q&A or abstention."""
    body = await read_body(request, AskBody)
    limited = _screened_when_limited(request, Task.ASK, body)
    if limited is not None:
        return limited
    return _ai_response(request, await _ai(request).ask(body, partition(request)))


@router.post("/v1/ai/notice", name="ai_notice")
async def ai_notice(request: Request) -> Response:
    """Public RWA notice preview from approved facts."""
    body = await read_body(request, NoticeBody)
    limited = _screened_when_limited(request, Task.NOTICE, body)
    if limited is not None:
        return limited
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
