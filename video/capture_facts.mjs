// Capture every number and line the demo video quotes, from the running app (no AI calls).
// Usage (app running on BASE via video/serve.py): node video/capture_facts.mjs
// Writes the server's responses and the screen text to video/raw/facts/*.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const require = createRequire(join(ROOT, 'web/package.json'));
const { chromium } = require('@playwright/test');
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000';
const RAW = join(ROOT, 'video/raw/facts');
mkdirSync(RAW, { recursive: true });

const save = (name, data) => writeFileSync(join(RAW, `${name}.json`), JSON.stringify(data, null, 1));
const get = async (path) => (await fetch(`${BASE}${path}`)).json();
const post = async (path, body) =>
  (await fetch(`${BASE}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const NO = { adult_managed: false, allow_remote: false };

// ---- API facts (all deterministic; the notice runs without consent, so no model call).
save('status', await get('/v1/status'));
for (const place of ['anand_vihar', 'dwarka_sector_21', 'karkarduma']) {
  save(`conditions-${place}`, await get(`/v1/conditions?locality=${place}`));
}
for (const language of ['en', 'hi']) {
  save(
    `notice-karkarduma-${language}`,
    await post('/v1/ai/notice', {
      as_of: '2026-11-12',
      locality: 'karkarduma',
      language,
      consent: NO,
      safety: null,
      ventilation: 'unknown',
      include: null,
    }),
  );
}

// ---- UI facts: household A typed into the real setup, consent left unticked.
const browser = await chromium.launch({ channel: 'chrome' });
const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
const plans = [];
page.on('response', async (r) => {
  if (r.url().endsWith('/v1/plan') && r.request().method() === 'POST') plans.push(await r.json());
});
await page.goto(`${BASE}/#/profile`);
await page.getByRole('heading', { level: 1 }).first().waitFor();
await page.getByLabel('Locality').selectOption('anand_vihar');
await page.getByRole('button', { name: 'Continue' }).click();
await page.getByLabel('Nothing is burning indoors').check();
await page.getByRole('button', { name: 'Continue' }).click();
await page.getByLabel('Cooking fuel in use').selectOption('lpg');
await page.getByLabel('Rooms').selectOption('multiple');
await page.getByRole('button', { name: 'Continue' }).click();
await page.getByLabel('Usual start').fill('08:00');
await page.getByLabel('How long (minutes)').first().fill('30');
await page.getByLabel('It can move between').fill('08:00');
await page.getByLabel('and', { exact: true }).fill('15:00');
await page.getByLabel('How do you go?').selectOption('walk');
await page.getByLabel('Starts at').fill('15:30');
await page.getByLabel('How long (minutes)').nth(1).fill('30');
await page.getByRole('button', { name: 'Build my plan' }).click();
const hero = page.getByRole('region', { name: 'Your best move today' });
await hero.waitFor();
await page.waitForLoadState('networkidle');
const text = {};
text.hero = await hero.innerText();
text.station = await page.getByRole('region', { name: 'PM2.5 at the station' }).innerText();
text.more = await page.locator('section[aria-labelledby="more-h"]').innerText();
for (const [key, value] of [
  ['Length (m)', '4'],
  ['Width (m)', '3'],
  ['Height (m)', '2.5'],
]) {
  await page.getByLabel(key).fill(value);
}
await page.getByRole('button', { name: 'Size it' }).click();
await page.waitForLoadState('networkidle');
text.more_sized = await page.locator('section[aria-labelledby="more-h"]').innerText();
text.page = await page.locator('main').innerText();
save('plan-A', plans.at(-1));

// "Only after 14:00".
await page.getByLabel('Only after').fill('14:00');
await page.getByRole('button', { name: 'Apply' }).click();
await page.waitForLoadState('networkidle');
await page.waitForTimeout(500);
text.hero_after = await hero.innerText();
save('plan-A-after-14', plans.at(-1));

/** Back to Household, walk to the events step, change it, rebuild and return the hero text. */
async function rebuild(change) {
  await page.goto(`${BASE}/#/profile`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await change.locality?.();
  for (let i = 0; i < 3; i += 1) await page.getByRole('button', { name: 'Continue' }).click();
  await change.events?.();
  await page.getByRole('button', { name: 'Build my plan' }).click();
  await hero.waitFor();
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
}

// Travel mode left blank.
await rebuild({ events: () => page.getByLabel('How do you go?').selectOption('') });
text.hero_no_mode = await hero.innerText();
save('plan-A-no-mode', plans.at(-1));

// Dwarka Sector 21: no station near enough.
await rebuild({ locality: () => page.getByLabel('Locality').selectOption('dwarka_sector_21') });
text.dwarka_main = await page.locator('main').innerText();
save('plan-dwarka', plans.at(-1));
save('ui-text', text);
console.log('plans captured:', plans.length);
await browser.close();
