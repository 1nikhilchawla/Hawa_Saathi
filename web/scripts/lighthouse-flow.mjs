// V-1: a Lighthouse user flow over the populated app, not only the first-visit page.
// Navigate to #/profile, choose the example household, then take snapshots of Today, Ask, RWA
// and Help. Needs the app on BASE (e.g. `make demo`) and is run by `make lighthouse-flow`, which
// supplies lighthouse and puppeteer-core through npx. Writes docs/LIGHTHOUSE.md (scores with the
// date and versions) and the full report to web/.lighthouseci/flow-report.html (not committed).
/* global document, window -- used only inside callbacks that run in the page */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

const root = new URL('../../', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const BASE = process.env.BASE ?? 'http://127.0.0.1:8000';
const CATEGORIES = ['performance', 'accessibility', 'best-practices', 'seo'];

/** Import a package from web/node_modules, or from the npx folder whose .bin is on PATH. */
async function load(name) {
  try {
    return await import(name);
  } catch {
    for (const dir of (process.env.PATH ?? '').split(delimiter)) {
      if (!dir.endsWith(`node_modules${sep}.bin`) && !dir.endsWith('node_modules/.bin')) continue;
      try {
        const resolved = createRequire(join(dirname(dir), 'index.js')).resolve(name);
        return await import(pathToFileURL(resolved).href);
      } catch {
        // Not in this folder; try the next one.
      }
    }
  }
  throw new Error(`${name} is not installed: run this through \`make lighthouse-flow\``);
}

/** Wait until the page contains `text` (textContent: CSS text-transform does not change it). */
async function waitForText(page, text) {
  await page.waitForFunction((t) => document.body.textContent.includes(t), { timeout: 15_000 }, text);
}

/** Click the first button whose text is exactly `label`. */
async function clickButton(page, label) {
  await page.waitForFunction(
    (l) => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === l),
    { timeout: 15_000 },
    label,
  );
  await page.evaluate((l) => {
    [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === l).click();
  }, label);
}

/** Go to a hash route in the same document and wait for its heading text. */
async function route(page, hash, heading) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await waitForText(page, heading);
}

const { startFlow } = await load('lighthouse');
const puppeteerModule = await load('puppeteer-core');
const puppeteer = puppeteerModule.default ?? puppeteerModule;
const executablePath = process.env.CHROME_PATH || chromium.executablePath();
const browser = await puppeteer.launch({ executablePath, headless: true });
const page = await browser.newPage();
const flow = await startFlow(page, { name: 'Hawa Saathi: example household' });

await flow.navigate(`${BASE}/#/profile`, { name: 'Household (first visit, navigation)' });
await flow.startTimespan({ name: 'Choose the example household (timespan)' });
await clickButton(page, 'Try an example household');
await route(page, '#/today', 'Air you breathe');
await flow.endTimespan();
await flow.snapshot({ name: 'Today (snapshot)' });
await route(page, '#/ask', 'Your question');
await flow.snapshot({ name: 'Ask (snapshot)' });
await route(page, '#/rwa', 'Draft notice');
await flow.snapshot({ name: 'RWA (snapshot)' });
await route(page, '#/help', 'Help · मदद');
await flow.snapshot({ name: 'Help (snapshot)' });

const result = await flow.createFlowResult();
mkdirSync(join(root, 'web/.lighthouseci'), { recursive: true });
writeFileSync(join(root, 'web/.lighthouseci/flow-report.html'), await flow.generateReport());
writeFileSync(join(root, 'web/.lighthouseci/flow-result.json'), JSON.stringify(result));
await browser.close();

const first = result.steps[0].lhr;
const SCORED = (ref, lhr) => !['notApplicable', 'manual', 'informative'].includes(lhr.audits[ref.id]?.scoreDisplayMode);
/** A 0–100 score; in a snapshot or timespan, performance is "passed/total audits", as in the report. */
const score = (lhr, id) => {
  const category = lhr.categories[id];
  if (!category) return 'n/a';
  if (id === 'performance' && lhr.gatherMode !== 'navigation') {
    const refs = category.auditRefs.filter((ref) => SCORED(ref, lhr));
    const passed = refs.filter((ref) => (lhr.audits[ref.id]?.score ?? 0) >= 0.9).length;
    return `${passed}/${refs.length} audits`;
  }
  return category.score === null ? 'n/a' : String(Math.round(category.score * 100));
};
const rows = result.steps.map((step) => `| ${step.name} | ${CATEGORIES.map((id) => score(step.lhr, id)).join(' | ')} |`);
const missed = result.steps.flatMap((step) =>
  step.lhr.gatherMode === 'navigation'
    ? []
    : step.lhr.categories.performance.auditRefs
        .filter((ref) => SCORED(ref, step.lhr) && (step.lhr.audits[ref.id]?.score ?? 0) < 0.9)
        .map((ref) => {
          const audit = step.lhr.audits[ref.id];
          const value = audit.displayValue ? `: ${audit.displayValue}` : '';
          return `- ${step.name}: \`${ref.id}\` (${audit.title}${value})`;
        }),
);
const today = new Date().toISOString().slice(0, 10);
const doc = [
  '# Lighthouse user flow',
  '',
  `Run on ${today} by \`make lighthouse-flow\` (\`web/scripts/lighthouse-flow.mjs\`) against the`,
  `built app served by uvicorn on ${BASE}, as \`make demo\` serves it.`,
  `Lighthouse ${first.lighthouseVersion}, ${first.environment.hostUserAgent.match(/(?:HeadlessChrome|Chrome)\/[\d.]+/)?.[0] ?? 'Chrome'}, ${first.configSettings.formFactor} form factor, ${first.configSettings.throttlingMethod} throttling.`,
  '',
  'The flow opens the household page, chooses the example household, then audits Today, Ask, RWA',
  'and Help with that plan loaded. Only the navigation step gets a performance score: Lighthouse',
  'reports a timespan or snapshot as the number of performance audits passed, and a timespan has',
  'no accessibility or SEO category ("n/a").',
  '',
  '| Step | Performance | Accessibility | Best practices | SEO |',
  '|---|---:|---:|---:|---:|',
  ...rows,
  '',
  ...(missed.length ? ['Performance audits not passed:', '', ...missed, ''] : []),
  'The full report (all audits per step) is written to `web/.lighthouseci/flow-report.html`,',
  'which is not committed. Numbers move a little between runs and machines.',
  '',
].join('\n');
writeFileSync(join(root, 'docs/LIGHTHOUSE.md'), doc);
console.log(rows.join('\n'));
