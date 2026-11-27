# One HTTPS web service: Node builds the web app, then a slim Python image serves it with
# `make demo`. No secrets are baked in; every key arrives as a host environment variable.
FROM node:22.18.0-slim AS web
WORKDIR /src/web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY data/ /src/data/
COPY config/ /src/config/
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_FROZEN=1 \
    UV_LINK_MODE=copy \
    DEMO_HOST=0.0.0.0 \
    PORT=8000
RUN apt-get update \
    && apt-get install -y --no-install-recommends make \
    && rm -rf /var/lib/apt/lists/* \
    && pip install --no-cache-dir uv==0.12.17
WORKDIR /srv
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev
COPY Makefile ./
COPY app/ app/
COPY config/ config/
COPY data/ data/
COPY --from=web /src/web/dist web/dist
RUN useradd --create-home --uid 10001 hawa && chown -R hawa /srv
USER hawa
EXPOSE 8000
CMD ["make", "demo"]
