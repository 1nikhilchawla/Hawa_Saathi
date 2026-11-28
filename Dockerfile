# One HTTPS web service: Node builds the web app, then a slim Python image serves it with
# uvicorn as a non-root user. No secrets are baked in; every key arrives as a host environment
# variable. The host sets PORT; HTTPS terminates at the host's proxy (see docs/DEPLOY.md).
FROM node:22.18.0-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY data/ /src/data/
COPY config/ /src/config/
RUN npm run build

FROM python:3.12.14-slim AS app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_FROZEN=1 \
    UV_LINK_MODE=copy \
    PATH="/srv/.venv/bin:$PATH" \
    PORT=8000
RUN pip install --no-cache-dir uv==0.12.17
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY app/ app/
COPY config/ config/
COPY contracts/ contracts/
COPY data/ data/
COPY --from=web /src/web/dist web/dist
# The server writes nothing to disk, so the code stays root-owned and read-only for this user.
RUN useradd --no-create-home --uid 10001 hawa
USER 10001
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:' + os.environ.get('PORT', '8000') + '/healthz', timeout=4)"]
# One worker: the rate limiter, AI cache and daily call cap live in this process's memory.
CMD ["sh", "-c", "exec uvicorn app.main:app --host 0.0.0.0 --port \"${PORT:-8000}\" --workers 1 --no-server-header"]
