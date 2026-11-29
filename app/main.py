"""FastAPI application factory: one shared httpx client per lifespan, one Uvicorn worker.

The built React app is served from the same origin. CORS is enabled only for the exact
development origin; production is same-origin.
"""

from __future__ import annotations

import mimetypes
from collections.abc import AsyncIterator, Callable
from contextlib import AbstractAsyncContextManager, asynccontextmanager

import httpx
from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware

from app import BUILD_VERSION
from app.adapters import TTLCache
from app.api.controls import Controls, RateLimiter
from app.api.routes import router
from app.conditions import now_for
from app.config import WEB_DIST, Settings, load_settings, registry
from app.llm.cache import AICache
from app.llm.port import make_provider
from app.llm.tasks import AIService
from app.planner import IST


def _error(request: Request, status: int, message_id: str) -> JSONResponse:
    """Sanitised error body; never echoes the request."""
    request_id = request.scope.get("state", {}).get("request_id", "")
    return JSONResponse(
        {"code": status, "message_id": message_id, "request_id": request_id}, status_code=status
    )


def _lifespan(
    config: Settings, transport: httpx.AsyncBaseTransport | None
) -> Callable[[FastAPI], AbstractAsyncContextManager[None]]:
    """The app's lifespan: one shared HTTP client and the AI service while the app runs."""

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        """Open the shared HTTP client and the AI service for the app's lifetime."""
        async with httpx.AsyncClient(transport=transport, follow_redirects=False) as client:
            app.state.client = client
            app.state.ai = AIService(
                make_provider(config, client),
                AICache(secret=config.session_hmac_key),
                clock=lambda: now_for(config.replay_clock, IST),
                daily_cap=config.daily_llm_calls,
                trace_dir=config.ai_trace_dir,
            )
            yield

    return lifespan


def _add_error_handlers(app: FastAPI) -> None:
    """Every error leaves as the sanitised JSON shape; nothing echoes the request or a trace."""

    @app.exception_handler(StarletteHTTPException)
    async def http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        """Map an HTTP error to the JSON error shape, keeping Retry-After on 429."""
        detail = (
            exc.detail
            if isinstance(exc.detail, str) and exc.detail.startswith("error.")
            else "error.not_found"
            if exc.status_code == 404
            else "error.http"
        )
        response = _error(request, exc.status_code, detail)
        retry = (exc.headers or {}).get("retry-after")
        if retry is not None:
            response.headers["retry-after"] = retry
        return response

    @app.exception_handler(RequestValidationError)
    async def invalid(request: Request, _exc: RequestValidationError) -> JSONResponse:
        """Answer a request body that fails validation with error.invalid_shape (422)."""
        return _error(request, 422, "error.invalid_shape")

    # Keep unexpected failures in the public error envelope without exposing internals.
    @app.exception_handler(Exception)
    async def unavailable(request: Request, _exc: Exception) -> JSONResponse:
        """Answer an unexpected failure with error.unavailable (503), never a stack trace."""
        return _error(request, 503, "error.unavailable")


def create_app(
    settings: Settings | None = None, transport: httpx.AsyncBaseTransport | None = None
) -> FastAPI:
    """Build the app. Tests pass a mock transport; production uses the real network."""
    config = settings or load_settings()
    app = FastAPI(
        title="Hawa Saathi",
        version=BUILD_VERSION,
        lifespan=_lifespan(config, transport),
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
    )
    app.state.settings = config
    app.state.revisions = {}
    minute = float(registry().dec("min_per_hour"))
    app.state.obs_cache = TTLCache(ttl_seconds=registry().int("obs_cache") * minute)
    app.state.forecast_cache = TTLCache(ttl_seconds=registry().int("forecast_cache") * minute)
    _add_error_handlers(app)
    app.include_router(router)
    # Some platforms' MIME tables (Windows) lack web fonts; without these StaticFiles sends
    # application/octet-stream, and gzip would recompress an already-compressed font.
    mimetypes.add_type("font/woff2", ".woff2")
    mimetypes.add_type("font/woff", ".woff")
    if WEB_DIST.exists():
        app.mount("/", StaticFiles(directory=WEB_DIST, html=True), name="web")
    # Gzip JSON, HTML, JS and CSS over the size floor. Fonts, images and other
    # compressed types are left alone (Starlette's list covers woff/woff2, png, jpeg, webp, avif,
    # gif, zip and gzip). It sits inside `Controls`, which adds the security headers afterwards.
    app.add_middleware(
        GZipMiddleware,
        minimum_size=registry().int("gzip_min_bytes"),
        exclude_content_types=DEFAULT_EXCLUDED_CONTENT_TYPES,
    )
    if config.allowed_origin and config.app_env == "development":
        app.add_middleware(
            CORSMiddleware,
            allow_origins=[config.allowed_origin],
            allow_methods=["GET", "POST"],
            allow_headers=["content-type"],
            allow_credentials=True,
        )
    return app


def asgi(
    settings: Settings | None = None, transport: httpx.AsyncBaseTransport | None = None
) -> Controls:
    """The FastAPI app wrapped in the request controls."""
    config = settings or load_settings()
    return Controls(create_app(config, transport), config, RateLimiter())


app = asgi()
