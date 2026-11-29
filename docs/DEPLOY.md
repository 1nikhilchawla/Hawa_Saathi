# Deploy

Hawa Saathi is live on Antideploy at <https://hawa-saathi.antideploy.app>. The [health endpoint](https://hawa-saathi.antideploy.app/healthz) reports the running build.

## What the image does

[`Dockerfile`](../Dockerfile) has two stages:

1. `node:22.18.0-slim` runs `npm ci` and builds `web/dist`.
2. `python:3.12.14-slim` installs the locked runtime dependencies with uv 0.12.17, copies
   `app/`, `config/`, `contracts/`, `data/` and the built `web/dist`, and runs as user `10001`
   (not root; the code stays root-owned and read-only).

It starts `uvicorn app.main:app --host 0.0.0.0 --port $PORT --workers 1 --no-server-header`.
`PORT` comes from the environment (default 8000). One worker on purpose: the rate limiter, the AI
cache and the daily AI call cap live in that process. A `HEALTHCHECK` calls `/healthz` every 30 s.
TLS is not handled in the container; the host's proxy terminates HTTPS.

## 1. Build and smoke-test the image locally

```powershell
docker build -t hawa-saathi .
```

```powershell
$bytes = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes); $key = ($bytes | ForEach-Object { $_.ToString('x2') }) -join ''
```

```powershell
docker run --rm -d --name hawa -p 8000:8000 -e APP_ENV=production -e SESSION_HMAC_KEY=$key hawa-saathi
```

```powershell
docker inspect --format '{{.State.Health.Status}}' hawa
```

Expect `healthy` after about 30 s, then open `http://127.0.0.1:8000/#/profile`. Stop it with
`docker stop hawa`.

## 2. Deploy on Antideploy

The first deployment on 28 Nov 2026 followed
<https://antideploy.com/agent.md>; the application id is in [`.antideploy.json`](../.antideploy.json)
and the account token stays in `~/.antideploy/config.json`, outside the repository.

1. The variables in §3 below were written once with `PUT /api/v1/secrets` (body `{"env": {…}}`),
   with `SESSION_HMAC_KEY` generated on the machine and never printed. `PORT` is set by the host.
   On 29 Nov 2026 AI was turned on with one more `PUT` (it merges; the other names stayed):
   `ANTHROPIC_API_KEY` read from the local `.env` and never printed, `ENABLE_PAID_AI=true` and
   `DAILY_LLM_CALLS=300`, followed by a deploy of build 0.2.1.
2. The upload is the Git-tracked tree without the demo video (the platform caps an upload at
   28 MiB), so `.env` and other ignored files can never be sent:

   ```bash
   git ls-files | grep -v '^video/out/' > /tmp/files.txt && tar -czf /tmp/deploy.tgz -T /tmp/files.txt
   curl -X POST "https://antideploy.com/api/v1/deploy?applicationId=$APP_ID" \
     -H "Authorization: Bearer $TOKEN" -F "archive=@/tmp/deploy.tgz"
   ```

3. The platform builds the [`Dockerfile`](../Dockerfile) and serves it on its HTTPS proxy. That
   proxy hands the app an internal `Host`, so the same-origin check also accepts the address in
   `X-Forwarded-Host` when `TRUST_PROXY_HEADERS=true` (without it every browser POST was a 403).
4. Watch `GET /api/v1/deployments/<taskId>` until `succeeded`, then run §4 against the live URL.

## 3. Environment

| Variable | Value | Why |
|---|---|---|
| `APP_ENV=production` | required | refuses a missing, short or example session key at start-up |
| `PUBLIC_HTTPS=true` | required behind HTTPS | sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` and `Secure` cookies |
| `TRUST_PROXY_HEADERS=true` | only behind the host's proxy | rate limits use the client address from `X-Forwarded-For` |
| `SESSION_HMAC_KEY` | 32+ random characters, in the secret store | partitions the private AI cache |
| `PORT` | set by the host | the port uvicorn binds |
| `ENABLE_PAID_AI` | `false` until the owner confirms a key and a spend cap | no paid model call before that |
| `ANTHROPIC_API_KEY` | secret store only | keep it out of `.env.example` and Git |
| `LLM_PROVIDER`, `MODEL_ID`, `ANTHROPIC_VERSION` | `anthropic`, `claude-haiku-5-5`, `2026-10-21` | names only |
| `DAILY_LLM_CALLS` | `300` on the live app (1–100,000) | provider calls per day for the whole server; at the cost measured on 27 Nov 2026 (about $0.00026 a call) 300 calls is about $0.08 a day |
| `OPENAQ_API_KEY` | optional, secret store | turns on the live station feed |
| `REPLAY_CLOCK` | leave empty | demo pin for screenshots (`HH:MM`); it also picks the CAMS hour |

To turn AI on later: set a monthly spend limit in the Anthropic console, add
`ANTHROPIC_API_KEY` to the secret store, and only then set `ENABLE_PAID_AI=true`.

## 4. Post-deploy checks

```powershell
$base = 'https://hawa-saathi.antideploy.app'
```

```powershell
(Invoke-WebRequest "$base/healthz" -UseBasicParsing).Headers['Strict-Transport-Security']
```

Expect `max-age=31536000; includeSubDomains` (HSTS present).

```powershell
try { (Invoke-WebRequest "$base/docs" -UseBasicParsing).StatusCode } catch { $_.Exception.Response.StatusCode.value__ }
```

Expect `404`: the API docs, `/redoc` and `/openapi.json` are switched off.

```powershell
(Invoke-WebRequest "$base/healthz" -UseBasicParsing).Headers['Server']
```

The app sends no `Server` header, so expect nothing. If a value appears it comes from the host's
proxy or CDN; check that it does not name uvicorn.

```powershell
Invoke-RestMethod "$base/v1/status"
```

Expect `providerEnabled False`, `mode template`, `liveStation False` and `lastProvider` empty
until AI is on (then `providerEnabled True`, `mode model`, as on the live app since 29 Nov 2026);
the response holds provider and model names, never a key.

In the browser, build the example plan, open Help with a hazard question, confirm that leaving
Help requires an explicit choice, and check the Sources page. Review the response headers on
a successful API call and a rejected request.

The [pre-deploy handoff](history/DEPLOY_HISTORY.md) records the original local build status and Render option.
