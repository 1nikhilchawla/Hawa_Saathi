import { expect, test, type Page } from '@playwright/test';

// PERF-01: Lighthouse measured CLS 0.174 while the example plan loads (household → example →
// Today). The page must reserve the final layout while it loads, so nothing already on screen moves.

interface Shift {
  value: number;
  sources: string[];
}

interface ShiftWindow {
  __shifts: Shift[];
}

interface LayoutShiftEntry extends PerformanceEntry {
  value: number;
  hadRecentInput: boolean;
  sources: { node: Node | null }[];
}

/** Start recording layout shifts that were not caused by recent input, as CLS does. */
async function recordShifts(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as ShiftWindow;
    w.__shifts = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries() as LayoutShiftEntry[]) {
        if (entry.hadRecentInput) continue;
        w.__shifts.push({
          value: entry.value,
          sources: entry.sources.map((s) => {
            const el = s.node instanceof Element ? s.node : s.node?.parentElement;
            if (!el) return '?';
            const label = el.getAttribute('aria-label') ?? el.querySelector('h1,h2,h3')?.textContent ?? '';
            const parent = el.parentElement ? `${el.parentElement.tagName.toLowerCase()}.${[...el.parentElement.classList].join('.')}` : '';
            return `${parent} > ${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${label}" ${el.outerHTML.slice(0, 120)}`;
          }),
        });
      }
    }).observe({ type: 'layout-shift' });
  });
}

const CASES = [
  { title: 'PERF-01: example household → Today shifts nothing at 412px (CLS < 0.1)', viewport: { width: 412, height: 823 } },
  { title: 'PERF-01: example household → Today shifts nothing at 1280px (CLS < 0.1)', viewport: { width: 1280, height: 800 } },
];

for (const { title, viewport } of CASES) {
  test(title, async ({ page }) => {
    await page.setViewportSize(viewport);
    // The throttling Lighthouse applied to its timespan (devtools: 562.5 ms request latency,
    // 1474.56 / 675 Kbps, 4x CPU), so loading states stay on screen as they do on a phone;
    // without it every request lands before the first paint and nothing shifts.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 562.5,
      downloadThroughput: (1474.56 * 1024) / 8,
      uploadThroughput: (675 * 1024) / 8,
    });
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
    await page.goto('/#/profile');
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await recordShifts(page);
    await expect(page.getByRole('button', { name: 'Try an example household' })).toBeVisible();
    // As in the Lighthouse flow: a scripted click (no user input, so no shift is excused) and
    // straight on to Today by changing the hash.
    await page.evaluate(() => {
      const example = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Try an example household');
      example?.click();
      window.location.hash = '#/today';
    });
    await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(1000);
    const shifts = await page.evaluate(() => (window as unknown as ShiftWindow).__shifts);
    const cls = shifts.reduce((sum, s) => sum + s.value, 0);
    console.log(`CLS at ${viewport.width}px: ${cls.toFixed(4)} from ${shifts.length} shift(s)`);
    expect(cls, JSON.stringify(shifts, null, 1)).toBeLessThan(0.1);
  });
}
