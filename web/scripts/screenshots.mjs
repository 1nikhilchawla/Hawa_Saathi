// Release screenshots. Default: the local app (must be running on BASE, e.g. `make demo`) at
// 360 px and 1280 px for every route, the example household, a family's own household and the
// dark theme, saved to docs/screenshots/final/. With --reference URL: a few read-only
// screenshots of the reference service's public first-visit and example flows, saved to
// docs/screenshots/reference/ (normal browsing only; nothing is fetched beyond the page itself).
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const root = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const args = process.argv.slice(2);
const refIndex = args.indexOf('--reference');
const reference = refIndex === -1 ? null : args[refIndex + 1];
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000';
const WIDTHS = [360, 1280];

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });

// HYG-01: no committed file over `max_tracked_file_bytes`; a longer page is kept at viewport height.
const constants = JSON.parse(readFileSync(join(root, 'config/constants.json'), 'utf-8'));
const MAX_BYTES = Number(constants.entries.find((c) => c.name === 'max_tracked_file_bytes').value);

async function shot(page, dir, name) {
  await page.waitForLoadState('networkidle');
  const path = join(dir, `${name}.png`);
  await page.screenshot({ path, fullPage: true });
  if (statSync(path).size > MAX_BYTES) {
    await page.screenshot({ path, fullPage: false });
    console.log(`${dir}/${name}.png (viewport height: the full page was over the size limit)`);
    return;
  }
  console.log(`${dir}/${name}.png`);
}

async function fresh(context, url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  return page;
}

if (reference) {
  const dir = join(root, 'docs/screenshots/reference');
  mkdirSync(dir, { recursive: true });
  for (const width of WIDTHS) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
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
  const dir = join(root, 'docs/screenshots/final');
  mkdirSync(dir, { recursive: true });
  for (const width of WIDTHS) {
    const context = await browser.newContext({ viewport: { width, height: 900 }, colorScheme: 'light' });
    for (const route of ['profile', 'today', 'ask', 'rwa', 'help', 'sources']) {
      const page = await fresh(context, `${BASE}/#/${route}`);
      await shot(page, dir, `${route}-${width}`);
      await page.close();
    }
    // The example household: Today with its plan, and the read-only Household summary.
    let page = await fresh(context, `${BASE}/#/today`);
    await page.getByRole('button', { name: 'Try an example household' }).click();
    await page.getByRole('article', { name: 'Air you breathe' }).waitFor();
    await shot(page, dir, `example-today-${width}`);
    await page.goto(`${BASE}/#/profile`);
    await page.getByRole('heading', { level: 2, name: 'Example household' }).waitFor();
    await shot(page, dir, `example-household-${width}`);
    // F4: the same plan in Hindi (English kept only where marked lang="en").
    await page.getByRole('button', { name: 'हिं', exact: true }).click();
    await page.goto(`${BASE}/#/today`);
    await page.getByRole('article', { name: 'आपकी साँस की हवा' }).waitFor();
    await shot(page, dir, `example-today-hi-${width}`);
    // V-3: every other route in Hindi, with the example plan still loaded (same document).
    for (const route of ['profile', 'ask', 'rwa', 'help', 'sources']) {
      await page.goto(`${BASE}/#/${route}`);
      await page.getByRole('heading', { level: 1 }).first().waitFor();
      await shot(page, dir, `${route}-hi-${width}`);
    }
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
    await shot(page, dir, `user-today-${width}`);
    await page.close();
    // Safety help with the exit question open.
    page = await fresh(context, `${BASE}/#/profile`);
    await page.getByLabel('Locality').selectOption('anand_vihar');
    await page.getByRole('button', { name: 'Continue' }).click();
    await page.getByLabel('Angithi / charcoal').click();
    await page.getByRole('button', { name: 'Leave safety help' }).click();
    await shot(page, dir, `help-exit-question-${width}`);
    await context.close();
  }
  const dark = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  const page = await fresh(dark, `${BASE}/#/today`);
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await page.getByRole('article', { name: 'Air you breathe' }).waitFor();
  await shot(page, dir, 'example-today-dark-1280');
  await dark.close();
}
await browser.close();
