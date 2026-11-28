import { expect, test, type Page } from '@playwright/test';

const ROUTES = ['profile', 'today', 'ask', 'rwa', 'help', 'sources'];

function luminance(rgb: string): number {
  const [r, g, b] = (rgb.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((v) => Number(v) / 255);
  const lin = (c: number) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(r ?? 0) + 0.7152 * lin(g ?? 0) + 0.0722 * lin(b ?? 0);
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
}

test('no horizontal page scroll on any route at 320px, 360px, 768px and 1280px', async ({ page }) => {
  test.setTimeout(150_000);
  for (const width of [320, 360, 768, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    for (const route of ROUTES) {
      await page.goto(`/#/${route}`);
      await page.reload();
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      if (route === 'today') {
        await page.getByRole('button', { name: 'Try an example household' }).click();
        await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
      }
      await page.waitForLoadState('networkidle');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${route} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});

/** Problems with the top bar at the current width: each control inside the viewport, unclipped,
 * at least 44 px each way, the wordmark text shown, and no sideways page scroll. */
async function headerProblems(page: Page, where: string): Promise<string[]> {
  return page.evaluate((label) => {
    const problems: string[] = [];
    const viewport = document.documentElement.clientWidth;
    const controls: [string, Element | null][] = [
      ['wordmark', document.querySelector('.topbar .brand')],
      ['EN', document.querySelector('.topbar .lang button[lang="en"]')],
      ['हिं', document.querySelector('.topbar .lang button[lang="hi"]')],
      ['Get help', document.querySelector('.topbar a[href="#/help"]')],
    ];
    for (const [name, el] of controls) {
      if (!(el instanceof HTMLElement) || el.offsetWidth === 0) {
        problems.push(`${label}: ${name} is not shown`);
        continue;
      }
      const box = el.getBoundingClientRect();
      if (box.left < 0 || box.right > viewport) {
        problems.push(`${label}: ${name} spans ${Math.round(box.left)}–${Math.round(box.right)} of ${viewport}px`);
      }
      if (box.width < 44 || box.height < 44) {
        problems.push(`${label}: ${name} is ${Math.round(box.width)}×${Math.round(box.height)}px`);
      }
      if (el.scrollWidth > el.clientWidth) problems.push(`${label}: ${name} is clipped`);
    }
    const wordmark = document.querySelector('.topbar .brand__name');
    if (!(wordmark instanceof HTMLElement) || wordmark.offsetWidth === 0) problems.push(`${label}: no wordmark text`);
    const sideways = document.documentElement.scrollWidth - viewport;
    if (sideways > 0) problems.push(`${label}: the page scrolls sideways by ${sideways}px`);
    return problems;
  }, where);
}

test('A11Y-03: at 320px every route fits in English and Hindi, with the wordmark, EN/हिं and Get help as 44px targets', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 640 });
  const problems: string[] = [];
  for (const lang of ['en', 'hi'] as const) {
    await page.goto('/#/today');
    await page.reload();
    await page.getByRole('button', { name: 'Try an example household' }).click();
    await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
    if (lang === 'hi') {
      // The language lives in memory only, so the routes below are reached in the same document.
      await page.getByRole('button', { name: 'हिं', exact: true }).click();
      await expect(page.locator('html')).toHaveAttribute('lang', 'hi');
    }
    for (const route of ROUTES) {
      await page.goto(`/#/${route}`);
      await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
      await page.waitForLoadState('networkidle');
      problems.push(...(await headerProblems(page, `${lang} ${route}`)));
    }
  }
  expect(problems).toEqual([]);
});

test('the bottom tab bar is visible on a 360px phone and hidden on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto('/#/today');
  await expect(page.getByRole('navigation', { name: 'Main (mobile)' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Main', exact: true })).toBeHidden();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('navigation', { name: 'Main (mobile)' })).toBeHidden();
});

test('the Help call button text has at least 4.5:1 contrast and a visible focus ring', async ({ page }) => {
  await page.goto('/#/help');
  const call = page.getByRole('link', { name: /Call 112/ });
  const colors = await call.evaluate((el) => {
    const style = getComputedStyle(el);
    return { fg: style.color, bg: style.backgroundColor, decoration: style.textDecorationLine };
  });
  expect(contrast(colors.fg, colors.bg)).toBeGreaterThanOrEqual(4.5);
  expect(colors.decoration).toBe('none');
  await call.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const outline = await call.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
});

test('tab order follows the visual order of the shell', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/#/profile');
  await page.reload();
  const names: string[] = [];
  for (let i = 0; i < 10; i += 1) {
    await page.keyboard.press('Tab');
    names.push(await page.evaluate(() => (document.activeElement?.textContent ?? '').trim().slice(0, 40)));
  }
  expect(names.slice(0, 10)).toEqual([
    'Skip to main content',
    'Hawa Saathi',
    expect.stringContaining('Recorded on'),
    'EN',
    'हिं',
    'Get help',
    'Household',
    'Today',
    'Ask',
    'RWA notice',
  ]);
});

test('U-2: at 360px the hourly chart fits its card and every label is at least 12px', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/#/today');
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
  const scroller = page.locator('.chart__scroll');
  await scroller.scrollIntoViewIfNeeded();
  const fit = await scroller.evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(fit).toBeLessThanOrEqual(1);
  const sizes = await page.locator('.chart__scroll svg text').evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().height));
  expect(sizes.length).toBeGreaterThan(0);
  // Rendered glyph boxes of 12px text are at least about 12px tall.
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(11.5);
  await expect(page.getByRole('button', { name: 'Show as table' })).toBeVisible();
});

test('U-3: at 360px the wordmark stays visible, the language toggle is whole and the tab labels fit one line', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/#/profile');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const brand = await page.locator('.brand__name').boundingBox();
  expect(brand?.width ?? 0).toBeGreaterThan(40);
  const toggle = await page.locator('.topbar .lang').evaluate((el) => el.scrollWidth - el.clientWidth);
  expect(toggle).toBeLessThanOrEqual(0);
  const rwa = page.getByRole('navigation', { name: 'Main (mobile)' }).getByRole('link', { name: 'RWA notice' });
  await expect(rwa).toHaveText('RWA', { useInnerText: true });
  const heights = await page.locator('.bottomnav a').evaluateAll((links) => links.map((a) => a.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
});
