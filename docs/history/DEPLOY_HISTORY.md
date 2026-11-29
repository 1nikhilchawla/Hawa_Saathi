> Historical record (dated). Kept for traceability; not the current reference. Current docs: README.md, docs/VERIFICATION.md, docs/DEPLOY.md.

# Deployment history

## 28 Nov 2026 pre-deploy handoff

Hawa Saathi is **not deployed**. These are the steps for the owner. Nothing here has been run
against a host yet, and the image has not been built on this machine (the Docker daemon was not
running on 28 Nov 2026), so step 1 is the first real build.

**Render (free, HTTPS included).** The repository's [`render.yaml`](../../render.yaml) is a
Blueprint for one Docker web service with health check `/healthz`.

1. Push the repository ([`PUSH.md`](PUSH.md) steps 1–6).
2. At https://dashboard.render.com choose **New → Blueprint** and pick the repository.
3. When asked for `ANTHROPIC_API_KEY` and `OPENAQ_API_KEY`, leave them empty for now. Render
   generates `SESSION_HMAC_KEY` and stores it as a secret.
4. Apply, wait for the deploy to turn green, and copy the `https://<service>.onrender.com` URL.

The post-deploy checks used `https://<service>.onrender.com` as the example address.

**Any other Docker host.** Run the same image behind the host's HTTPS proxy, pass the variables
below through the platform's secret store (never a file in the repository), and let the host set
`PORT`.

See [the current Antideploy guide](../DEPLOY.md).
