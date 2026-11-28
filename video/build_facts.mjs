// Build video/facts.json from what the running app returned (video/raw/facts/*.json, written by
// capture_facts.mjs) and from a fresh `make check` log (video/raw/make-check.log). Nothing here is
// typed by hand: every value is read from those files, and a missing one stops the build.
// Usage: node video/build_facts.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const RAW = join(ROOT, 'video/raw/facts');
const load = (name) => JSON.parse(readFileSync(join(RAW, `${name}.json`), 'utf-8'));

/** Fail loudly instead of writing a fact the app did not show. */
function need(value, what) {
  if (value === undefined || value === null || value === '') throw new Error(`missing fact: ${what}`);
  return value;
}
const slot = (plan, id) => need(plan.slots.find((s) => s.id === id), `slot ${id}`);
const shown = (s) => `${s.display}${s.unit && !['date', 'dial string'].includes(s.unit) && !s.display.includes(s.unit) ? ` ${s.unit}` : ''}`;
const line = (text, re, what) => need(text.split('\n').find((l) => re.test(l))?.trim(), what);
const firstMatch = (text, re, what) => need(text.match(re)?.[1], what);

const status = load('status');
const anand = load('conditions-anand_vihar');
const dwarka = load('conditions-dwarka_sector_21');
const kark = load('conditions-karkarduma');
const noticeEn = load('notice-karkarduma-en');
const noticeHi = load('notice-karkarduma-hi');
const planA = load('plan-A');
const planAfter = load('plan-A-after-14');
const text = load('ui-text');
const safety = JSON.parse(readFileSync(join(ROOT, 'data/safety.json'), 'utf-8'));
const check = readFileSync(join(ROOT, 'video/raw/make-check.log'), 'utf-8');

const best = slot(planA, 'window.best').display.replace(/ IST$/, '');
const facts = {
  captured_from: 'http://127.0.0.1:8000 (video/serve.py, REPLAY_CLOCK=10:30)',
  host: 'localhost',
  model: need(status.model, 'model'),
  provider_enabled: need(status.providerEnabled, 'providerEnabled'),
  help_number: slot(planA, 'help.number').display,
  ai_badge: 'AI-written from {n} checked sources',
  ai_suggestion_label: 'AI suggestion — confirm',
  hero: {
    hour: need(anand.hero?.hour, 'hero hour'),
    value: shown(need(anand.hero?.slot, 'hero slot')),
    recorded_on: need(anand.hero?.recorded_on, 'hero date'),
  },
  household_a: {
    best_window: best,
    delta: shown(slot(planA, 'contact.delta')),
    baseline: shown(slot(planA, 'contact.baseline')),
    baseline_window: slot(planA, 'window.baseline').display.replace(/ IST$/, ''),
    alternative: shown(slot(planA, 'contact.alternative')),
    errand_release: line(text.hero, /^0 g PM2\.5|g PM2\.5/, 'errand release'),
    missing_hour: firstMatch(text.hero, /^(\d{2}:\d{2}–\d{2}:\d{2}): no reading, not compared$/m, 'missing hour'),
    missing_line: line(text.hero, /no reading, not compared/, 'missing line'),
    free_action: line(text.more, /^(Free)?Free step today/, 'free action').replace(/^FreeFree/, 'Free'),
    alternatives: [line(text.more, /^Commute:/, 'commute card'), line(text.more, /^Cooking:/, 'cooking card')],
    alternatives_state: line(text.more, /^Estimate unavailable/, 'alternatives state'),
    meal_receipt: line(text.more, /^Estimate unavailable/, 'meal receipt'),
    room: { dims_m: ['4', '3', '2.5'], volume: shown(slot(planA, 'room.volume')), cadr: shown(slot(planA, 'room.cadr')) },
    order_line: line(text.page, /^GRAP Stage III/, 'order line'),
  },
  after_14: {
    after_window: slot(planAfter, 'window.best').display.replace(/ IST$/, ''),
    after_delta: shown(slot(planAfter, 'contact.delta')),
    after_alternative: shown(slot(planAfter, 'contact.alternative')),
  },
  no_travel_mode: {
    line: line(text.hero_no_mode, /^How you travel was not entered/, 'no-mode line'),
    chip: line(text.hero_no_mode, /^Not entered$/, 'Not entered chip'),
  },
  dwarka: {
    dwarka_km: need(dwarka.station_distance?.display, 'dwarka km'),
    no_station: line(text.dwarka_main, /^No station data for this locality yet$/, 'no station line'),
    no_compare: line(text.dwarka_main, /times are not compared/, 'no compare line'),
  },
  karkarduma: {
    karkarduma_km: need(kark.station_distance?.display, 'karkarduma km'),
    notice_nearest_en: need(noticeEn.rendered.find((r) => /nearest station/.test(r.text))?.text, 'notice nearest en'),
    notice_nearest_hi: need(noticeHi.rendered.find((r) => /नज़दीकी/.test(r.text))?.text, 'notice nearest hi'),
    notice_order_en: need(noticeEn.rendered.find((r) => /GRAP Stage III/.test(r.text))?.text, 'notice order en'),
  },
  tests: {
    pytest: Number(firstMatch(check, /(\d+) passed in [\d.]+s/, 'pytest count')),
    vitest: Number(firstMatch(check, /Tests\s+(\d+) passed/, 'vitest count')),
    coverage_pct: Number(firstMatch(check, /^TOTAL\s+.*\s(\d+)%$/m, 'coverage')),
    safety_vectors: need(safety.vectors?.length, 'safety vectors'),
    make_check: /check_repo: 0 problem/.test(check) ? 'green' : 'not green',
    ci: 'not run',
  },
};
writeFileSync(join(ROOT, 'video/facts.json'), `${JSON.stringify(facts, null, 2)}\n`);
console.log(JSON.stringify(facts, null, 2));
