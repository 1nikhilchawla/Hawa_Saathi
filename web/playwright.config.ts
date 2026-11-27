import { defineConfig, devices } from '@playwright/test';

// E01 runs against the real FastAPI server serving the built app on one origin.
// Locally, PW_CHANNEL=chrome reuses an installed Google Chrome instead of downloading Chromium.
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8000',
    serviceWorkers: 'allow',
    ...devices['Desktop Chrome'],
    channel: process.env.PW_CHANNEL,
  },
  webServer: {
    command: 'uv run uvicorn app.main:app --host 127.0.0.1 --port 8000 --workers 1 --no-server-header',
    cwd: '..',
    url: 'http://127.0.0.1:8000/healthz',
    reuseExistingServer: !process.env.CI,
    env: { APP_ENV: 'test', ENABLE_PAID_AI: 'false' },
    timeout: 60_000,
  },
});
