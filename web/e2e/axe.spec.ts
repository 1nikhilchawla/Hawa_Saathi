import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

// Real-browser axe gate: jsdom cannot see layout-driven rules such as scrollable-region-focusable.
// The app's CSP forbids injected scripts, so this test alone bypasses CSP to load axe-core.
test.use({ bypassCSP: true });

const AXE = fileURLToPath(new URL('../node_modules/axe-core/axe.min.js', import.meta.url));
const ROUTES = ['profile', 'today', 'ask', 'rwa', 'help', 'sources'];
const WIDTHS = [360, 1280];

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

test('every route has no serious or critical axe finding at 360px and 1280px', async ({ page }) => {
  test.setTimeout(120_000);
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
      for (const f of findings) {
        if (f.impact === 'serious' || f.impact === 'critical') {
          problems.push(`${route} @ ${width}px: ${f.id} (${f.impact}) on ${f.targets.join(', ')}`);
        }
      }
    }
  }
  expect(problems).toEqual([]);
});
