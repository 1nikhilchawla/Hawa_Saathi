// Release screenshots: the README and gallery screens, from the local app (must be running on BASE with
// REPLAY_CLOCK=13:05, e.g. `make demo`), saved as WebP to docs/screenshots/. The two AI-on screens
// (ai-interpret-1280, ai-ask-1280) need a key and are captured during the live AI check
// (docs/AI_LIVE_CHECK.md), not here. With --reference URL: a few read-only screenshots of the
// reference service's public first-visit and example flows, saved to docs/screenshots/reference/
// (ignored by git; normal browsing only, nothing is fetched beyond the page itself).
//
// SIZE-02: each capture stays in memory and ffmpeg (on PATH) encodes it with libwebp at quality
// 80; a file over `max_screenshot_bytes` is captured again at viewport height.
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const root = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const args = process.argv.slice(2);
const refIndex = args.indexOf('--reference');
const reference = refIndex === -1 ? null : args[refIndex + 1];
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000';

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });

const constants = JSON.parse(readFileSync(join(root, 'config/constants.json'), 'utf-8'));
const MAX_BYTES = Number(constants.entries.find((c) => c.name === 'max_screenshot_bytes').value);

/** Encode an in-memory capture as WebP at `path`; returns the file size in bytes. */
function webp(capture, path) {
  const ffmpeg = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'png_pipe', '-i', '-'];
  const run = spawnSync('ffmpeg', [...ffmpeg, '-c:v', 'libwebp', '-quality', '80', path], {
    input: capture,
  });
  if (run.status !== 0) throw new Error(`ffmpeg could not encode ${path}: ${run.stderr}`);
  return statSync(path).size;
}

async function shot(page, dir, name) {
  await page.waitForLoadState('networkidle');
  const path = join(dir, `${name}.webp`);
  if (webp(await page.screenshot({ fullPage: true }), path) > MAX_BYTES) {
    webp(await page.screenshot({ fullPage: false }), path);
    console.log(`${path} (viewport height: the full page was over the size limit)`);
    return;
  }
  console.log(path);
}

async function fresh(context, url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  return page;
}

async function exampleToday(context) {
  const page = await fresh(context, `${BASE}/#/today`);
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await page.getByRole('article', { name: 'Air you breathe' }).waitFor();
  return page;
}

async function toHindi(page, route) {
  await page.getByRole('button', { name: 'हिं', exact: true }).click();
  await page.goto(`${BASE}/#/${route}`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
}

const light = (width) => browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' });

if (reference) {
  const dir = join(root, 'docs/screenshots/reference');
  mkdirSync(dir, { recursive: true });
  for (const width of [360, 1280]) {
    const context = await light(width);
    const page = await context.newPage();
    await page.goto(reference);
    await page.waitForLoadState('networkidle');
    await shot(page, dir, `first-visit-${width}`);
    const example = page.getByRole('button', { name: /Try an example household/i });
    if (await example.count()) {
      await example.first().click();
      await shot(page, dir, `example-household-${width}`);
    }
    await context.close();
  }
} else {
  const dir = join(root, 'docs/screenshots');
  mkdirSync(dir, { recursive: true });

  // 1280 px: the blank first visit, RWA and Sources, then the example plan in English and Hindi.
  let context = await light(1280);
  for (const route of ['profile', 'rwa', 'sources']) {
    const page = await fresh(context, `${BASE}/#/${route}`);
    await shot(page, dir, `${route}-1280`);
    await page.close();
  }
  let page = await exampleToday(context);
  await shot(page, dir, 'example-today-1280');
  await toHindi(page, 'today');
  await page.getByRole('article', { name: 'आपकी साँस की हवा' }).waitFor();
  await shot(page, dir, 'example-today-hi-1280');
  await context.close();

  // 360 px: the example plan, Ask in Hindi, a family's own household and the exit question.
  context = await light(360);
  page = await exampleToday(context);
  await shot(page, dir, 'example-today-360');
  await toHindi(page, 'ask');
  await shot(page, dir, 'ask-hi-360');
  await page.close();
  // A family's own household (Karkarduma), entered through the blank setup.
  page = await fresh(context, `${BASE}/#/profile`);
  await page.getByLabel('Locality').selectOption('karkarduma');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Nothing is burning indoors').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Usual start').fill('09:00');
  await page.getByLabel('How long (minutes)').first().fill('45');
  await page.getByLabel('It can move between').fill('09:00');
  await page.getByLabel('and', { exact: true }).fill('17:00');
  await page.getByRole('button', { name: 'Build my plan' }).click();
  await page.getByRole('article', { name: 'Air you breathe' }).waitFor();
  await shot(page, dir, 'user-today-360');
  await page.close();
  // Safety help with the exit question open.
  page = await fresh(context, `${BASE}/#/profile`);
  await page.getByLabel('Locality').selectOption('anand_vihar');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Angithi / charcoal').click();
  await page.getByRole('button', { name: 'Leave safety help' }).click();
  await shot(page, dir, 'help-exit-question-360');
  await context.close();

  // The example plan in the dark theme.
  const dark = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  page = await exampleToday(dark);
  await shot(page, dir, 'example-today-dark-1280');
  await dark.close();
}
await browser.close();
