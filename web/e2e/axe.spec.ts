import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

// Real-browser axe gate: jsdom cannot see layout-driven rules such as scrollable-region-focusable.
// The app's CSP forbids injected scripts, so this test alone bypasses CSP to load axe-core.
test.use({ bypassCSP: true });

const AXE = fileURLToPath(new URL('../node_modules/axe-core/axe.min.js', import.meta.url));
const ROUTES = ['profile', 'today', 'ask', 'rwa', 'help', 'sources'];
const WIDTHS = [320, 360, 1280];

interface Finding {
  id: string;
  impact: string | null;
  targets: string[];
}

interface AxeWindow {
  axe: {
    run: (
      context: Document,
      options: { runOnly: string[] },
    ) => Promise<{ violations: { id: string; impact: string | null; nodes: { target: string[] }[] }[] }>;
  };
}

/** Run axe on the current page; return each serious or critical finding labelled with `where`. */
async function audit(page: Page, where: string): Promise<string[]> {
  await page.waitForLoadState('networkidle');
  await page.addScriptTag({ path: AXE });
  const findings: Finding[] = await page.evaluate(async () => {
    const { axe } = window as unknown as AxeWindow;
    const result = await axe.run(document, {
      runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
    });
    return result.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      targets: v.nodes.map((n) => n.target.join(' ')),
    }));
  });
  return findings
    .filter((f) => f.impact === 'serious' || f.impact === 'critical')
    .map((f) => `${where}: ${f.id} (${f.impact}) on ${f.targets.join(', ')}`);
}

/** Load the example household from a fresh document, so no earlier state carries over. */
async function exampleHousehold(page: Page) {
  await page.goto('/#/today');
  await page.reload();
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
}

test('every route has no serious or critical axe finding at 320px, 360px and 1280px', async ({ page }) => {
  test.setTimeout(180_000);
  const problems: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 800 });
    for (const route of ROUTES) {
      await page.goto(`/#/${route}`);
      await page.reload();
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      if (route === 'today') {
        // Audit the full plan, not only the onboarding call-to-action.
        await page.getByRole('button', { name: 'Try an example household' }).click();
        await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
      }
      problems.push(...(await audit(page, `${route} @ ${width}px`)));
    }
  }
  expect(problems).toEqual([]);
});

/** Hindi on every route, Help with English shown, and the emergency in English, both and Hindi. */
async function hindiAndEmergency(page: Page, width: number): Promise<string[]> {
  const problems: string[] = [];
  await page.setViewportSize({ width, height: 800 });

  // Hindi on every route, with the example plan loaded (the language lives in memory only).
  await exampleHousehold(page);
  await page.getByRole('button', { name: 'हिं', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
  for (const route of ROUTES) {
    await page.goto(`/#/${route}`);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    problems.push(...(await audit(page, `hi ${route} @ ${width}px`)));
  }
  // Help in Hindi with the English text shown too.
  await page.goto('/#/help');
  await page.getByRole('button', { name: 'Read in English' }).click();
  await expect(page.getByRole('button', { name: 'Read in English' })).toHaveAttribute('aria-pressed', 'true');
  problems.push(...(await audit(page, `hi help + English @ ${width}px`)));

  // The emergency screen: a fire typed into Ask, in English, then with Hindi shown too.
  await exampleHousehold(page);
  await page.getByRole('link', { name: 'Ask', exact: true }).click();
  await page.getByLabel('Your question').fill('ghar mein aag lagi hai, saans nahi aa rahi');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Get everyone out of the building now.');
  problems.push(...(await audit(page, `en emergency @ ${width}px`)));
  await page.getByRole('button', { name: 'हिंदी में पढ़ें' }).click();
  await expect(page.getByRole('button', { name: 'हिंदी में पढ़ें' })).toHaveAttribute('aria-pressed', 'true');
  problems.push(...(await audit(page, `en emergency + Hindi @ ${width}px`)));

  // The same emergency with the app in Hindi.
  await page.getByRole('button', { name: 'हिं', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  problems.push(...(await audit(page, `hi emergency @ ${width}px`)));
  return problems;
}

test('V-2: every route in Hindi, the emergency screen and both Help language states pass axe', async ({ page }) => {
  test.setTimeout(180_000);
  const problems: string[] = [];
  for (const width of [360, 1280]) problems.push(...(await hindiAndEmergency(page, width)));
  expect(problems).toEqual([]);
});

// A11Y-03: the same pass at 320 px, in a session of its own (the per-session rate limit refuses a
// third width in one session).
test('A11Y-03: at 320px every route in Hindi, the emergency screen and both Help language states pass axe', async ({ page }) => {
  test.setTimeout(120_000);
  expect(await hindiAndEmergency(page, 320)).toEqual([]);
});
