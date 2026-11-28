// Record the live chapters of the demo video (Ch 1–6) from the running app.
// Usage: app running via `uv run python video/serve.py <cap> video/raw/trace`, then
//   node video/record_demo.mjs
// Headed Chrome, clean context, CSS 1280×720 at deviceScaleFactor 1.5 (1920×1080 frames), captured
// with a CDP screencast (JPEG q95) and assembled to 30 fps H.264 per chapter in video/raw/.
// Every input is typed from video/inputs.json; each chapter also writes chN.events.json (marker
// times and element boxes) for the labels, zooms and trace panels added in the edit.
import { mkdirSync, readFileSync, rmSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const require = createRequire(join(ROOT, 'web/package.json'));
const { chromium } = require('@playwright/test');
const BASE = 'http://127.0.0.1:8000';
const RAW = join(ROOT, 'video/raw');
const TRACE = join(RAW, 'trace');
const input = JSON.parse(readFileSync(join(ROOT, 'video/inputs.json'), 'utf-8'));
const A = input.household_a;
// DRY=1: consent stays unticked, so every AI path answers from templates (no provider call) — a
// free rehearsal of every selector, move and clip export before a paid take.
const DRY = process.env.DRY === '1';
// ONLY=ch3: re-record just the edge-case chapter (it makes no AI call); household A is set up off
// camera first, the same way video/capture_facts.mjs does.
const ONLY = process.env.ONLY ?? '';
const facts = JSON.parse(readFileSync(join(ROOT, 'video/facts.json'), 'utf-8'));

const problems = [];
const aiCalls = [];
let lastAiAt = 0;
const traceCount = () => (existsSync(TRACE) ? readdirSync(TRACE).filter((f) => f.endsWith('.json')).length : 0);

// ---------------------------------------------------------------- browser
const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--disable-extensions', '--window-size=1320,860'] });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  deviceScaleFactor: 1.5,
  bypassCSP: true, // recording context only: lets the cursor overlay script run under the app's CSP
  colorScheme: 'light',
  locale: 'en-GB', // 24-hour time inputs
  permissions: ['clipboard-read', 'clipboard-write'],
});
await context.addInitScript(() => {
  // Visible cursor and click ripple, drawn in the page so the screencast records them.
  const install = () => {
    if (document.getElementById('__rec-cursor')) return;
    const cursor = document.createElement('div');
    cursor.id = '__rec-cursor';
    cursor.innerHTML =
      '<svg width="28" height="28" viewBox="0 0 28 28"><path d="M4 2 L4 22 L9.5 17 L13 25 L16.5 23.5 L13 15.8 L20.5 15.8 Z" fill="#1c2321" stroke="#ffffff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    Object.assign(cursor.style, {
      position: 'fixed', left: '0', top: '0', zIndex: '2147483647', pointerEvents: 'none',
      transform: 'translate(640px, 360px)', filter: 'drop-shadow(0 1px 2px rgb(0 0 0 / 0.35))',
    });
    document.documentElement.appendChild(cursor);
    document.addEventListener('mousemove', (e) => {
      cursor.style.transform = `translate(${e.clientX - 4}px, ${e.clientY - 2}px)`;
    }, true);
    document.addEventListener('mousedown', (e) => {
      const ring = document.createElement('div');
      Object.assign(ring.style, {
        position: 'fixed', left: `${e.clientX - 18}px`, top: `${e.clientY - 18}px`, width: '36px', height: '36px',
        borderRadius: '50%', border: '3px solid #0f5e57', zIndex: '2147483646', pointerEvents: 'none', opacity: '0.9',
        transition: 'transform 380ms ease-out, opacity 380ms ease-out',
      });
      document.documentElement.appendChild(ring);
      requestAnimationFrame(() => { ring.style.transform = 'scale(1.8)'; ring.style.opacity = '0'; });
      setTimeout(() => ring.remove(), 450);
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
});
const page = await context.newPage();
page.on('console', (m) => { if (m.type() === 'error') problems.push(`console: ${m.text()}`); });
page.on('pageerror', (e) => problems.push(`pageerror: ${e.message}`));
page.on('response', async (r) => {
  if (r.status() === 429) problems.push(`429 on ${r.url()}`);
  if (/\/v1\/ai\//.test(r.url()) && r.request().method() === 'POST') {
    try {
      const body = await r.json();
      aiCalls.push({ url: r.url().replace(BASE, ''), mode: body.mode, reason: body.reason });
    } catch { /* body not JSON */ }
  }
});
const cdp = await context.newCDPSession(page);

// ---------------------------------------------------------------- capture
let clip = null;
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  if (clip) {
    const file = join(clip.dir, `f${String(clip.frames.length).padStart(6, '0')}.jpg`);
    writeFileSync(file, Buffer.from(data, 'base64'));
    clip.frames.push({ file, ts: metadata.timestamp });
  }
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
const hold = (ms) => page.waitForTimeout(ms);
const cursorAt = { x: 640, y: 360 };
async function startClip(name) {
  const dir = join(RAW, 'frames', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  clip = { name, dir, frames: [], events: [], t0: Date.now() / 1000 };
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
  await page.mouse.move(cursorAt.x + 1, cursorAt.y); // force a first frame
  await hold(400);
}
async function stopClip() {
  await hold(300);
  await cdp.send('Page.stopScreencast');
  const end = Date.now() / 1000;
  const { name, frames, events, t0 } = clip;
  clip = null;
  const lines = [];
  frames.forEach((f, i) => {
    const next = i + 1 < frames.length ? frames[i + 1].ts : end;
    lines.push(`file '${f.file.replaceAll('\\', '/')}'`, `duration ${Math.max(0.001, next - f.ts).toFixed(4)}`);
  });
  lines.push(`file '${frames.at(-1).file.replaceAll('\\', '/')}'`);
  const list = join(RAW, 'frames', `${name}.txt`);
  writeFileSync(list, lines.join('\n'));
  const out = join(RAW, `${name}.mp4`);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'fps=30,scale=1920:1080:flags=lanczos,format=yuv420p', '-c:v', 'libx264', '-crf', '16', '-preset', 'slow', '-movflags', '+faststart', out]);
  const offset = frames[0].ts - t0;
  writeFileSync(join(RAW, `${name}.events.json`), JSON.stringify(events.map((e) => ({ ...e, t: +(e.t - offset).toFixed(3) })), null, 1));
  console.log(`${name}: ${frames.length} frames -> ${out}`);
}
async function mark(label, locator) {
  if (!clip) return;
  const event = { label, t: Date.now() / 1000 - clip.t0 };
  if (locator) {
    const box = await locator.boundingBox().catch(() => null);
    if (box) event.box = { x: box.x * 1.5, y: box.y * 1.5, w: box.width * 1.5, h: box.height * 1.5 };
  }
  clip.events.push(event);
}

// ---------------------------------------------------------------- moves
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
async function stableBox(locator) {
  // Wait until the target stops moving (expanding panels, scrolls), as Playwright's click does.
  let last = null;
  for (let i = 0; i < 20; i += 1) {
    const box = await locator.boundingBox();
    if (box && last && Math.abs(box.x - last.x) < 0.5 && Math.abs(box.y - last.y) < 0.5) return box;
    last = box;
    await hold(80);
  }
  return last;
}
async function moveTo(locator, dx = null) {
  await locator.waitFor({ state: 'visible' });
  await locator.scrollIntoViewIfNeeded();
  await hold(150);
  let box = await stableBox(locator);
  // Keep targets clear of the sticky top bar and the bottom tab bar.
  if (box.y < 110 || box.y + box.height > 720 - 80) {
    await page.mouse.wheel(0, box.y + box.height / 2 - 360);
    await hold(350);
    box = await stableBox(locator);
  }
  // dx: aim this many CSS px from the left edge instead of the centre (a time input's hour field).
  const to = { x: dx === null ? box.x + box.width / 2 : box.x + dx, y: box.y + box.height / 2 };
  const from = { ...cursorAt };
  const steps = 24;
  for (let i = 1; i <= steps; i += 1) {
    const k = ease(i / steps);
    await page.mouse.move(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k);
    await hold(18);
  }
  Object.assign(cursorAt, to);
}
async function click(locator, pause = 250, dx = null) {
  await moveTo(locator, dx);
  await hold(pause);
  if (process.env.DEBUG_CLICKS) {
    const hit = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.outerHTML.slice(0, 90), [cursorAt.x, cursorAt.y]);
    console.log('click at', Math.round(cursorAt.x), Math.round(cursorAt.y), '->', hit);
  }
  await page.mouse.down();
  await hold(70);
  await page.mouse.up();
}
async function typeInto(locator, text, { clear = false } = {}) {
  await click(locator);
  if (clear) {
    await page.keyboard.press('Control+A');
    await page.keyboard.press('Backspace');
  }
  await locator.pressSequentially(text, { delay: 80 });
}
async function typeTime(locator, hhmm) {
  // Click the hour field: a click on the centre of a narrow time input lands on the minutes and
  // the typed hour is lost (take 2 filmed "--:00" for "Only after"). Then check what the app holds.
  await click(locator, 250, 22);
  await locator.pressSequentially(hhmm.replace(':', ''), { delay: 80 });
  const value = await locator.inputValue();
  if (value !== hhmm) throw new Error(`time input holds "${value}", expected "${hhmm}"`);
}
async function expectText(locator, text, what) {
  const got = await locator.innerText();
  if (!got.includes(text)) throw new Error(`${what}: expected "${text}" on screen, got "${got.slice(0, 160)}"`);
}
async function choose(locator, value) {
  await moveTo(locator);
  await hold(300);
  await locator.selectOption(value);
  await hold(500);
}
async function scrollToEl(locator, top = 120) {
  await locator.waitFor({ state: 'visible' });
  const box = await locator.boundingBox();
  const delta = box.y - top;
  const steps = 18;
  for (let i = 0; i < steps; i += 1) {
    await page.mouse.wheel(0, delta / steps);
    await hold(22);
  }
  await hold(250);
}
const button = (name, exact = true) => page.getByRole('button', { name, exact });
const cardOf = (locator) => locator.locator('xpath=ancestor::*[contains(@class,"card")][1]');
async function aiGap() {
  const wait = 12500 - (Date.now() - lastAiAt);
  if (wait > 0) await hold(wait);
}
async function aiClick(locator, path) {
  await aiGap();
  const reply = page.waitForResponse((r) => r.url().endsWith(path) && r.request().method() === 'POST', { timeout: 30000 });
  await click(locator);
  const body = await (await reply).json();
  lastAiAt = Date.now();
  await page.waitForLoadState('networkidle');
  if (!DRY && body.mode !== 'model') {
    // A take without live model output is unusable: stop before spending the rest of the budget.
    writeFileSync(join(RAW, 'take-report.json'), JSON.stringify({ aborted: `${path} returned ${body.mode} (${body.reason})`, ai_responses: aiCalls, problems }, null, 1));
    await browser.close();
    throw new Error(`take aborted: ${path} returned ${body.mode} (${body.reason})`);
  }
  return body;
}

// ---------------------------------------------------------------- chapters
const hero = page.getByRole('region', { name: 'Your best move today' });

// Ch 3: live edge cases, from household A's plan at the top of Today.
async function chapter3() {
  await startClip('ch3');
  await mark('before', hero.locator('h2').first());
  await hold(1500);
  await mark('only_after', page.getByLabel('Only after'));
  await typeTime(page.getByLabel('Only after'), input.edge_cases.only_after);
  await hold(1300);
  await click(button('Apply'));
  await page.waitForLoadState('networkidle');
  await hold(400);
  await expectText(hero.locator('h2').first(), facts.after_14.after_window, 'only after');
  await scrollToEl(hero.locator('h2').first(), 130);
  await mark('after', hero.locator('h2').first());
  await hold(2500);
  async function backToEvents(change) {
    await click(page.getByRole('link', { name: 'Household' }).first());
    await page.getByLabel('Locality').waitFor();
    if (change.locality) await change.locality();
    for (let i = 0; i < 3; i += 1) {
      await click(button('Continue'), 120);
      await hold(350);
    }
    if (change.events) await change.events();
    await hold(1200);
    await click(button('Build my plan'));
    await hero.waitFor();
    await page.waitForLoadState('networkidle');
    await hold(400);
  }
  await backToEvents({
    events: async () => {
      await mark('mode_blank', page.getByLabel('How do you go?'));
      await choose(page.getByLabel('How do you go?'), input.edge_cases.travel_mode);
    },
  });
  const release = page.getByRole('article', { name: 'Pollution you release' }).first();
  await expectText(release, facts.no_travel_mode.line, 'travel mode blank');
  await scrollToEl(release);
  await mark('not_entered', release);
  await hold(2500);
  await backToEvents({
    locality: async () => {
      await mark('dwarka_pick', page.getByLabel('Locality'));
      await choose(page.getByLabel('Locality'), input.edge_cases.far_locality);
      await hold(800);
    },
  });
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await hold(300);
  await expectText(hero, facts.dwarka.no_station, 'Dwarka');
  await mark('no_station', hero);
  await hold(3000);
  await stopClip();
}

if (ONLY === 'ch3') {
  // Off camera: household A, typed the way the facts capture does (consent unticked: no AI call).
  await page.goto(`${BASE}/#/profile`);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  await page.getByLabel('Locality').selectOption(A.locality);
  await button('Continue').click();
  await page.getByLabel('Nothing is burning indoors').check();
  await button('Continue').click();
  await page.getByLabel('Cooking fuel in use').selectOption(A.fuel);
  await page.getByLabel('Rooms').selectOption(A.rooms);
  await page.getByLabel('What is fixed and what can move?').fill(A.routine_a);
  await button('Continue').click();
  await page.getByLabel('Usual start').fill(A.errand_start);
  await page.getByLabel('How long (minutes)').first().fill(A.errand_minutes);
  await page.getByLabel('It can move between').fill(A.errand_from);
  await page.getByLabel('and', { exact: true }).fill(A.errand_to);
  await page.getByLabel('How do you go?').selectOption(A.errand_mode);
  await page.getByLabel('Starts at').fill(A.pickup_start);
  await page.getByLabel('How long (minutes)').nth(1).fill(A.pickup_minutes);
  await button('Build my plan').click();
  await hero.waitFor();
  await page.waitForLoadState('networkidle');
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await hold(800);
  await chapter3();
  const report = { only: 'ch3', provider_calls_traced: traceCount(), ai_responses: aiCalls.map((c) => `${c.url} ${c.mode}`), problems };
  writeFileSync(join(RAW, 'take-report-ch3.json'), JSON.stringify(report, null, 1));
  console.log(JSON.stringify(report, null, 1));
  await browser.close();
  process.exit(problems.length ? 1 : 0);
}
rmSync(TRACE, { recursive: true, force: true });
await page.goto(`${BASE}/#/today`);
await page.getByRole('heading', { level: 1 }).first().waitFor();
await hold(800);

// Ch 1a: onboarding → household → GenAI interpret (A, then B).
await startClip('ch1a');
await mark('onboarding');
await hold(1200);
await click(button('Set up my household'));
await page.getByLabel('Locality').waitFor();
await mark('locality', page.getByLabel('Locality'));
await choose(page.getByLabel('Locality'), A.locality);
await hold(1200);
await click(button('Continue'));
await mark('safety', page.getByLabel('Nothing is burning indoors'));
await click(page.getByLabel('Nothing is burning indoors'));
await hold(1200);
await click(button('Continue'));
await choose(page.getByLabel('Cooking fuel in use'), A.fuel);
await choose(page.getByLabel('Rooms'), A.rooms);
const field = page.getByLabel('What is fixed and what can move?');
await mark('type_a', field);
await typeInto(field, A.routine_a);
await hold(800);
if (!DRY) {
  await click(page.getByLabel('An adult manages this household profile'));
  await click(page.getByLabel(/Send a redacted version to the AI provider/));
}
await hold(1300);
await mark('interpret_a');
const profileA = await aiClick(button('Interpret'), '/v1/ai/profile');
const proposal = page.getByRole('button', { name: 'Confirm these answers' });
if (!DRY) {
  await proposal.waitFor();
  await scrollToEl(page.getByText('AI suggestion — confirm'), 330);
  await mark('proposal_a', cardOf(proposal));
}
await hold(3000);
if (!DRY) await click(proposal);
await hold(1200);
await mark('type_b', field);
await typeInto(field, A.routine_b, { clear: true });
await hold(1300);
await mark('interpret_b');
const profileB = await aiClick(button('Interpret'), '/v1/ai/profile');
if (!DRY) {
  await proposal.waitFor();
  await scrollToEl(page.getByText('AI suggestion — confirm'), 330);
  await mark('proposal_b', cardOf(proposal));
}
await hold(3000);
await stopClip();

// Off camera: put routine A back so the events step offers its times.
await field.fill(A.routine_a);
await aiGap();
await button('Interpret').click();
await page.waitForResponse((r) => r.url().endsWith('/v1/ai/profile'));
lastAiAt = Date.now();
await page.waitForLoadState('networkidle');

// Ch 1b: confirm the times → travel mode → build.
await startClip('ch1b');
await click(button('Continue'));
await page.getByText('Times from your description').waitFor();
await mark('times', page.getByText('Times from your description'));
await hold(1200);
await click(button(`Use ${A.errand_start} as the errand start`));
await hold(600);
await typeInto(page.getByLabel('How long (minutes)').first(), A.errand_minutes, { clear: true });
await typeTime(page.getByLabel('It can move between'), A.errand_from);
await typeTime(page.getByLabel('and', { exact: true }), A.errand_to);
await mark('mode', page.getByLabel('How do you go?'));
await choose(page.getByLabel('How do you go?'), A.errand_mode);
await click(button(`Use ${A.pickup_start} for the pickup`));
await typeInto(page.getByLabel('How long (minutes)').nth(1), A.pickup_minutes, { clear: true });
await hold(1300);
await click(button('Build my plan'));
await hero.waitFor();
await page.waitForLoadState('networkidle');
await page.evaluate(() => window.scrollTo({ top: 0 }));
await hold(300);
await mark('plan', hero);
await hold(1800);
await stopClip();

// Ch 2: the plan and its impact.
await startClip('ch2');
await mark('best', hero.locator('h2').first());
await hold(2200);
const air = page.getByRole('article', { name: 'Air you breathe' });
await mark('receipts', hero);
await hold(1500);
await click(air.getByText('How we calculated this'));
await mark('how', air);
await hold(2200);
await click(hero.getByRole('button', { name: /CPCB\/DPCC station/ }).first());
await page.getByRole('dialog').waitFor();
await mark('source', page.getByRole('dialog'));
await hold(2500);
await page.keyboard.press('Escape');
await hold(600);
const chart = page.getByRole('img', { name: /one hour missing/ });
await scrollToEl(chart);
await mark('gap', chart);
await hold(2200);
const more = page.locator('section[aria-labelledby="more-h"]');
await scrollToEl(more);
await mark('more', more);
await hold(2500);
const [len, wid, hei] = A.room_dims_m;
await typeInto(page.getByLabel('Length (m)'), len, { clear: true });
await typeInto(page.getByLabel('Width (m)'), wid, { clear: true });
await typeInto(page.getByLabel('Height (m)'), hei, { clear: true });
await hold(1200);
await click(button('Size it'));
await page.waitForLoadState('networkidle');
await mark('cadr', page.getByText('Illustrative sizing target', { exact: false }).locator('..'));
await hold(2200);
await stopClip();

// Ch 3: live edge cases.
await page.evaluate(() => window.scrollTo({ top: 0 }));
await hold(400);
await chapter3();

// Off camera: back to household A (Anand Vihar, walking, no time limit).
await page.getByRole('link', { name: 'Household' }).first().click();
await page.getByLabel('Locality').selectOption(A.locality);
for (let i = 0; i < 3; i += 1) await button('Continue').click();
await page.getByLabel('How do you go?').selectOption(A.errand_mode);
await button('Build my plan').click();
await hero.waitFor();
await button('Clear').click();
await page.waitForLoadState('networkidle');

// Ch 4: GenAI in action.
await startClip('ch4');
await click(page.getByRole('link', { name: 'Ask', exact: true }).first());
const question = page.getByLabel('Your question');
await question.waitFor();
await mark('ask1_type', question);
await typeInto(question, input.ask.first);
await hold(1300);
const ask1 = await aiClick(button('Ask'), '/v1/ai/ask');
await scrollToEl(page.locator('.card').last(), 160);
await mark('ask1', page.locator('.card').last());
await hold(3500);
await mark('ask2_type', question);
await typeInto(question, input.ask.second, { clear: true });
await hold(1300);
const ask2 = await aiClick(button('Ask'), '/v1/ai/ask');
await scrollToEl(page.locator('.card').last(), 160);
await mark('ask2', page.locator('.card').last());
await hold(3500);
await click(button('हिं'));
await hold(800);
await click(page.getByRole('link', { name: 'आज' }).first());
const explainBtn = page.getByRole('button', { name: 'यह योजना समझाएँ' });
await explainBtn.waitFor();
await scrollToEl(explainBtn);
const explain = await aiClick(explainBtn, '/v1/ai/explain');
await hold(400);
const explainCard = page.locator('div.card[aria-live="polite"]').last();
await scrollToEl(explainCard);
await mark('explain', explainCard);
await hold(3500);
await click(button('EN'));
await hold(600);
await click(page.getByRole('link', { name: 'Ask', exact: true }).first());
await question.waitFor();
await mark('oos_type', question);
await typeInto(question, input.ask.out_of_scope, { clear: true });
await hold(1300);
await click(button('Ask'));
await page.getByText(/will not guess/).first().waitFor();
await scrollToEl(page.locator('.card').last(), 160);
await mark('oos', page.locator('.card').last());
await hold(3000);
await stopClip();

// Ch 5: safety first (the drill first: once help is open, Ask sits behind it).
const tracesBefore = traceCount();
await startClip('ch5');
await mark('drill_type', question);
await typeInto(question, input.safety.not_emergency, { clear: true });
await hold(1300);
await click(button('Ask'));
await page.waitForLoadState('networkidle');
await hold(400);
await scrollToEl(page.locator('.card').last(), 160);
await mark('drill', page.locator('.card').last());
await hold(2500);
await mark('fire_type', question);
await typeInto(question, input.safety.emergency, { clear: true });
await hold(1300);
await click(button('Ask'));
const alert = page.getByRole('alert');
await alert.waitFor();
await mark('emergency', alert);
await hold(3200);
await click(button('Leave safety help'));
await hold(800);
await mark('unsure', page.getByLabel(/Not sure/));
await hold(1500);
await click(button('Confirm'));
await hold(500);
await mark('still_help', alert);
await hold(2500);
await stopClip();
const fireCalls = traceCount() - tracesBefore;
if (fireCalls !== 0) problems.push(`safety chapter made ${fireCalls} AI call(s)`);

// Off camera: leave help with a clear yes.
await button('Leave safety help').click();
await page.getByLabel('Yes').check();
await button('Confirm').click();
await hold(500);

// Ch 6: for communities.
await startClip('ch6');
await click(page.getByRole('link', { name: 'RWA notice' }).first());
await page.getByLabel('Locality').waitFor();
await mark('rwa_locality', page.getByLabel('Locality'));
await choose(page.getByLabel('Locality'), input.community.locality);
await click(button('हिन्दी'));
await hold(1300);
const notice = await aiClick(button('Draft notice'), '/v1/ai/notice');
const nearest = page.getByText(/सबसे नज़दीकी स्टेशन/).first();
await nearest.waitFor();
await scrollToEl(nearest);
await mark('notice', nearest);
await hold(3500);
await click(page.getByRole('button', { name: /सूचना कॉपी करें|Copy notice/ }).first());
await mark('copied');
await hold(2000);
await stopClip();

// ---------------------------------------------------------------- report
const report = {
  ai_results: { profileA: profileA.mode, profileB: profileB.mode, ask1: ask1.mode, ask2: ask2.mode, explain: explain.mode, notice: notice.mode },
  provider_calls_traced: traceCount(),
  traces: existsSync(TRACE) ? readdirSync(TRACE).sort() : [],
  ai_responses: aiCalls.map((c) => `${c.url} ${c.mode} ${c.reason ?? ''}`),
  problems,
};
writeFileSync(join(RAW, 'take-report.json'), JSON.stringify(report, null, 1));
console.log(JSON.stringify(report, null, 1));
await browser.close();
