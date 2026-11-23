// Capture full-page screenshots of every route at 360, 768 and 1280 px.
// Usage: node scripts/screenshots.mjs <out-dir> [base-url]   (server must already be running)
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/screenshots.mjs <out-dir> [base-url]');
const base = process.argv[3] ?? 'http://127.0.0.1:8000';
const routes = ['profile', 'today', 'ask', 'rwa', 'help'];
const widths = [360, 768, 1280];
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL });
for (const width of widths) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
  const page = await context.newPage();
  for (const route of routes) {
    await page.goto(`${base}/#/${route}`);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(out, `${route}-${width}.png`), fullPage: true });
  }
  await context.close();
}
await browser.close();
console.log(`saved ${routes.length * widths.length} screenshots to ${out}`);
