> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# Push and deploy

Exact commands, in order, for Windows PowerShell from the repository root (`E:\PromptWar`).
On 28 Nov 2026 steps 1–3 and 6 were run and the code was pushed to the existing repository
<https://github.com/1nikhilchawla/Hawa_Saathi> with `git remote add origin` and
`git push -u origin main` in place of step 4's `gh repo create`. Render (steps 7–9) has not been
run; a URL counts as working only after step 8 passes on it.

## 1. Gates

```powershell
mingw32-make check
```

```powershell
mingw32-make e2e
```

```powershell
mingw32-make lighthouse
```

All three must end without an error.

## 2. Secret scan (tree and history) before anything leaves the machine

```powershell
winget install --id Gitleaks.Gitleaks -e
```

```powershell
gitleaks git . --redact --verbose
```

```powershell
gitleaks dir . --redact --verbose
```

Both scans must report `no leaks found`. The tests contain obviously fake sentinels
(`sk-secret-sentinel-0000`, `openaq-secret-sentinel-1234`); if gitleaks flags one, confirm it is
that sentinel before continuing. Only `.env.example` may be committed: `.env`, `reports/` and
`.claude/` are in `.gitignore`.

```powershell
git -c safe.directory=E:/PromptWar status --short --ignored | Select-String -Pattern '\.env|reports/|\.claude/'
```

Every line listed must start with `!!` (ignored); `.env.example` is the only committed env file.

## 3. Commit

```powershell
git -c safe.directory=E:/PromptWar add -A
```

```powershell
git -c safe.directory=E:/PromptWar commit -m "Reference parity: onboarding, plain labels, station hero, regional model, safe exit, sources page, tools"
```

## 4. Create the GitHub repository and push

```powershell
gh auth login
```

```powershell
gh repo create hawa-saathi --public --source=. --remote=origin --push
```

## 5. Watch the first CI run

```powershell
gh run watch --exit-status
```

## 6. Add the CI badge to the top of README.md

```powershell
$repo = gh repo view --json nameWithOwner -q .nameWithOwner; $path = (Resolve-Path README.md).Path; $text = [IO.File]::ReadAllText($path).Replace('<OWNER>/<REPO>', $repo); [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))
```

```powershell
git -c safe.directory=E:/PromptWar commit -am "README: CI badge"; git -c safe.directory=E:/PromptWar push
```

## 7. Deploy on Render (free HTTPS web service)

1. Sign in at https://dashboard.render.com and choose **New → Blueprint**.
2. Pick the `hawa-saathi` repository; Render reads [`render.yaml`](../../render.yaml) (Docker build,
   the image's own uvicorn start command, health check `/healthz`). The image, a local smoke
   test and the post-deploy checks are in [`docs/DEPLOY.md`](../DEPLOY.md).
3. When asked for `ANTHROPIC_API_KEY` and `OPENAQ_API_KEY`, leave them empty for now and keep
   `ENABLE_PAID_AI=false`. Render generates `SESSION_HMAC_KEY`.
4. Apply, wait for the deploy to turn green, and copy the service URL
   (`https://<service>.onrender.com`).

Environment variables (all set by `render.yaml` except the two keys):

| Variable | Value | Why |
|---|---|---|
| `APP_ENV` | `production` | refuses a weak or example session key |
| `PUBLIC_HTTPS` | `true` | sends `Strict-Transport-Security: max-age=31536000; includeSubDomains` and `Secure` cookies |
| `TRUST_PROXY_HEADERS` | `true` | rate limits use the client address behind Render's proxy |
| `SESSION_HMAC_KEY` | generated | cache partition key |
| `ENABLE_PAID_AI` | `false` | no paid model call until you confirm a key and a spend cap |
| `LLM_PROVIDER`, `MODEL_ID` | `anthropic`, `claude-haiku-5-5` | names only |
| `ANTHROPIC_API_KEY` | empty | set only in step 9 |
| `OPENAQ_API_KEY` | empty | set it to turn on the live station feed |

## 8. Verify the live URL

```powershell
$base = 'https://<service>.onrender.com'
```

```powershell
Invoke-RestMethod "$base/healthz"
```

Expect `status ok` and `build 0.2.1`.

```powershell
Invoke-RestMethod "$base/v1/status"
```

Expect `providerEnabled False` and `mode template` without a key; with AI on (the live app since
29 Nov 2026), `providerEnabled True` and `mode model`.

```powershell
(Invoke-WebRequest "$base/healthz" -UseBasicParsing).Headers | Format-List
```

Expect `Strict-Transport-Security`, `Content-Security-Policy`, `X-Content-Type-Options`,
`Referrer-Policy` and `Permissions-Policy`.

```powershell
(Invoke-RestMethod "$base/v1/replay").slots | Where-Object id -eq 'window.best' | Select-Object -ExpandProperty display
```

Expect `12:00–12:30`.

```powershell
Invoke-RestMethod -Method Post -Uri "$base/v1/ai/ask" -ContentType 'application/json; charset=utf-8' -Body '{"question":"kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai","pasted_notice":null,"language":"en","locality":"anand_vihar","as_of":"2026-11-12","consent":{"adult_managed":false,"allow_remote":false},"safety":null,"ventilation":"unknown"}' | Select-Object mode, reason
```

Expect `blocked` and `safety_emergency`.

Then, in a browser: the first visit shows the blank setup; **Try an example household** shows
the plan with the example banner; **Get help** → **Leave safety help** shows the question with
**Not sure** selected; **Sources & data** → **Check response headers now** lists HSTS.

Send me the URL once these pass; I will re-check it and only then put it at the top of the README.

## 9. Paid AI (only after you confirm)

Set a monthly spend limit in the Anthropic console first. Then, in Render → Environment, set
`ANTHROPIC_API_KEY`, and only after that `ENABLE_PAID_AI=true`. `GET /v1/status` then reports
`providerEnabled: true`, and model text is labelled "AI-written · checked".
