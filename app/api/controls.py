"""Request controls: body limits, MIME/origin checks, rate limits, security headers, logging.

All middleware is pure ASGI so limits apply to the byte stream, even without Content-Length.
Logs carry an allowlist only: route, build, cache hit/miss, state, elapsed ms, request ID.
"""

from __future__ import annotations

import json
import logging
import secrets
import time
from collections.abc import Awaitable, Callable, MutableMapping
from dataclasses import dataclass, field
from typing import Any

from app import BUILD_VERSION
from app.config import Settings, registry

Scope = MutableMapping[str, Any]
Message = MutableMapping[str, Any]
Receive = Callable[[], Awaitable[Message]]
Send = Callable[[Message], Awaitable[None]]
ASGIApp = Callable[[Scope, Receive, Send], Awaitable[None]]

LOG = logging.getLogger("hawa")
SESSION_COOKIE = "hs_sid"
# POST bodies that carry safety answers or free text: when rate-limited they still reach the
# route, which runs the deterministic safety gate first and answers 429 only if it is clear.
SCREENED_POSTS = ("/v1/ai/", "/v1/plan")
CSP = (
    "default-src 'self'; script-src 'self'; style-src 'self'; font-src 'self'; "
    "img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; "
    "base-uri 'none'; form-action 'self'"
)
SECURITY_HEADERS = {
    "content-security-policy": CSP,
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "permissions-policy": "geolocation=(), camera=(), microphone=()",
}


def error_body(code: int, message_id: str, request_id: str) -> bytes:
    """Sanitised error JSON; never echoes request text or upstream bodies."""
    return json.dumps({"code": code, "message_id": message_id, "request_id": request_id}).encode()


async def send_error(
    send: Send,
    code: int,
    message_id: str,
    request_id: str,
    extra: list[tuple[bytes, bytes]] | None = None,
) -> None:
    """Send a complete JSON error response."""
    body = error_body(code, message_id, request_id)
    headers = [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]
    await send({"type": "http.response.start", "status": code, "headers": headers + (extra or [])})
    await send({"type": "http.response.body", "body": body})


def _access_log(scope: Scope, path: str, status: int, started: float, request_id: str) -> None:
    """Log one allowlisted access record; nothing else from the request is ever logged."""
    LOG.info(
        json.dumps(
            {
                "route": scope.get(
                    "route_name", path if path.startswith(("/v1", "/healthz")) else "static"
                ),
                "build": BUILD_VERSION,
                "status": status,
                "cache": scope["state"].get("cache"),
                "state": scope["state"].get("outcome"),
                "elapsed_ms": round((time.perf_counter() - started) * 1000, 1),
                "request_id": request_id,
            }
        )
    )


def header(scope: Scope, name: bytes) -> str | None:
    """First request header value (latin-1 decoded) or None."""
    for key, value in scope.get("headers", []):
        if key == name:
            return str(value.decode("latin-1"))
    return None


def cookie(scope: Scope, name: str) -> str | None:
    """Read one cookie from the request."""
    raw = header(scope, b"cookie")
    if raw is None:
        return None
    for part in raw.split(";"):
        key, _, value = part.strip().partition("=")
        if key == name and value:
            return value
    return None


@dataclass(slots=True)
class Bucket:
    """Token bucket refilling `rate` tokens per minute."""

    tokens: float
    updated: float


@dataclass(slots=True)
class RateLimiter:
    """Per-client, per-class token buckets (AI and read classes)."""

    clock: Callable[[], float] = time.monotonic
    buckets: dict[tuple[str, str], Bucket] = field(default_factory=dict)

    def allow(self, client: str, kind: str) -> float | None:
        """Consume a token; return None when allowed or seconds to wait when limited.

        `kind` is "ai"/"read" for per-session buckets and "ip-ai"/"ip-read" for per-address
        buckets (more generous, because several households can share one address).
        """
        names = {
            "ai": "llm_rate",
            "read": "read_rate",
            "ip-ai": "llm_rate_ip",
            "ip-read": "read_rate_ip",
        }
        rate = registry().int(names[kind])
        minute = float(registry().dec("min_per_hour"))
        now = self.clock()
        bucket = self.buckets.get((client, kind))
        if bucket is None:
            bucket = Bucket(tokens=float(rate), updated=now)
            self.buckets[(client, kind)] = bucket
        bucket.tokens = min(float(rate), bucket.tokens + (now - bucket.updated) * rate / minute)
        bucket.updated = now
        if bucket.tokens >= 1:
            bucket.tokens -= 1
            return None
        return (1 - bucket.tokens) * minute / rate


class Controls:
    """One ASGI wrapper applying every control before the app runs."""

    def __init__(self, app: ASGIApp, settings: Settings, limiter: RateLimiter) -> None:
        """Wrap `app` with settings-driven controls."""
        self.app = app
        self.settings = settings
        self.limiter = limiter

    def _address(self, scope: Scope) -> str:
        """Client address for rate limiting (never logged); X-Forwarded-For only behind a proxy."""
        if self.settings.trust_proxy:
            forwarded = header(scope, b"x-forwarded-for")
            if forwarded:
                return forwarded.split(",")[0].strip()
        client = scope.get("client")
        return str(client[0]) if client else "unknown"

    def _allowed_origins(self, scope: Scope) -> set[str]:
        hosts = [header(scope, b"host") or ""]
        if self.settings.trust_proxy:
            # Behind the host's proxy, Host can be an internal name; the proxy reports the address
            # the browser used in X-Forwarded-Host (first value). A cross-site page cannot set it.
            forwarded = header(scope, b"x-forwarded-host")
            if forwarded:
                hosts.append(forwarded.split(",")[0].strip())
        scheme = "https" if self.settings.https else scope.get("scheme", "http")
        origins = {f"{scheme}://{host}" for host in hosts}
        if self.settings.allowed_origin and self.settings.app_env != "production":
            origins.add(self.settings.allowed_origin)
        return origins

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        """Apply origin, MIME, size, rate and header controls, then log an allowlist record."""
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request_id = secrets.token_hex(8)
        scope.setdefault("state", {})["request_id"] = request_id
        started = time.perf_counter()
        path: str = scope["path"]
        method: str = scope["method"]
        sid = cookie(scope, SESSION_COOKIE)
        new_sid = None
        if sid is None or len(sid) > 64:
            new_sid = secrets.token_urlsafe(24)
            sid = new_sid
        scope["state"]["session_id"] = sid
        status_box = {"status": 0}

        async def send_wrapped(message: Message) -> None:
            """Add security, HSTS, request-ID, cache and cookie headers at response start."""
            if message["type"] == "http.response.start":
                status_box["status"] = message["status"]
                headers = list(message.get("headers", []))
                headers += [(k.encode(), v.encode()) for k, v in SECURITY_HEADERS.items()]
                if self.settings.https:
                    headers.append(
                        (b"strict-transport-security", b"max-age=31536000; includeSubDomains")
                    )
                headers.append((b"x-request-id", request_id.encode()))
                cache_state = scope["state"].get("cache")
                if cache_state:
                    headers.append((b"x-cache", str(cache_state).encode()))
                if new_sid is not None:
                    secure = "; Secure" if self.settings.https else ""
                    headers.append(
                        (
                            b"set-cookie",
                            (
                                f"{SESSION_COOKIE}={new_sid}; Path=/; HttpOnly; "
                                f"SameSite=Strict{secure}"
                            ).encode(),
                        )
                    )
                message["headers"] = headers
            await send(message)

        try:
            await self._guarded(scope, receive, send_wrapped, path, method, sid, request_id)
        finally:
            _access_log(scope, path, status_box["status"], started, request_id)

    async def _guarded(
        self,
        scope: Scope,
        receive: Receive,
        send: Send,
        path: str,
        method: str,
        sid: str,
        request_id: str,
    ) -> None:
        if method == "POST":
            origin = header(scope, b"origin")
            if origin is not None and origin not in self._allowed_origins(scope):
                await send_error(send, 403, "error.origin", request_id)
                return
            ctype = (header(scope, b"content-type") or "").split(";")[0].strip().lower()
            if path != "/v1/session/reset" and ctype != "application/json":
                await send_error(send, 415, "error.media_type", request_id)
                return
        if path.startswith("/v1/") or path == "/healthz":
            kind = "ai" if path.startswith("/v1/ai/") else "read"
            wait = self.limiter.allow(self._address(scope), f"ip-{kind}")
            if wait is None:
                wait = self.limiter.allow(sid, kind)
            if wait is not None:
                retry = max(1, int(wait) + 1)
                if method == "POST" and path.startswith(SCREENED_POSTS):
                    scope["state"]["rate_limited"] = retry
                else:
                    await send_error(
                        send,
                        429,
                        "error.rate_limited",
                        request_id,
                        [(b"retry-after", str(retry).encode())],
                    )
                    return
        cap = registry().int("body_cap")
        declared = header(scope, b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > cap:
            await send_error(send, 413, "error.too_large", request_id)
            return
        received = 0
        too_large = False

        async def limited_receive() -> Message:
            """Pass body chunks through, counting bytes and flagging a body over the size cap."""
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > cap:
                    too_large = True
                    return {"type": "http.request", "body": b"", "more_body": False}
            return message

        scope["state"]["body_too_large"] = lambda: too_large
        await self.app(scope, limited_receive, send)
