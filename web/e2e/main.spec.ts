import { expect, test, type Page } from '@playwright/test';

async function today(page: Page) {
  // A reload clears in-memory household state (including a past emergency).
  await page.goto('/#/today');
  await page.reload();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
}

test('E01 household to archive, receipts, constraint, pin, swaps, RWA, emergency and offline return', async ({ page, context }) => {
  // Household on the replay day, no danger: walk the four steps.
  await page.goto('/#/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'My household' })).toBeVisible();
  await expect(page.locator('.topbar').getByText(/Historical replay/)).toBeVisible();
  for (let i = 0; i < 3; i += 1) await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Build my plan' }).click();

  // Archive, ranked window and the two receipts.
  const hero = page.getByRole('region', { name: 'Your best move today' });
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
  await expect(page.getByText('Archived observation · 12 Nov 2026 · Anand Vihar, Delhi - DPCC · on this date')).toBeVisible();
  await expect(hero.getByRole('heading', { name: 'Move the errand to 12:00–12:30' })).toBeVisible();
  const air = page.getByRole('article', { name: 'Air you breathe' });
  await expect(air).toContainText('25.5 µg·h/m³ less');
  await expect(air).toContainText('119.5 µg·h/m³ → 94.0 µg·h/m³');
  await expect(page.getByText('11:00–12:00: no reading, not compared')).toBeVisible();
  await expect(hero.getByRole('article', { name: 'Pollution you release' })).toContainText('0 g PM2.5');
  await expect(page.getByRole('region', { name: 'Legal order on this date' })).toContainText('GRAP Stage III in force on this date');
  await expect(page.getByRole('img', { name: /one hour missing \(11:00–12:00\)/ })).toBeVisible();

  // Commute swap, then "car still went".
  const commute = page.getByRole('region', { name: /Commute/ });
  await expect(commute).toContainText('0.014–0.021 g PM2.5');
  await commute.getByLabel('The car still went').check();
  await expect(commute).toContainText('The car still went, so nothing was avoided.');
  await expect(commute).toContainText('0 g PM2.5');

  // Cooking and the indoor sizer.
  await expect(page.getByRole('region', { name: /Cooking/ })).toContainText('7.74 g PM2.5');
  await expect(page.getByRole('region', { name: 'Indoors' })).toContainText('150 m³/h');

  // A constraint changes the plan; then "I can't change this" keeps the errand fixed.
  await hero.getByLabel('Only after').fill('14:00');
  await hero.getByRole('button', { name: 'Apply' }).click();
  await expect(hero.getByRole('heading', { name: 'Move the errand to 14:00–14:30' })).toBeVisible();
  await expect(air).toContainText('14.0 µg·h/m³ less');
  await hero.getByRole('button', { name: "I can't change this" }).click();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toContainText('No change claimed');
  await expect(hero.getByText('Kept as is — saving removed')).toBeVisible();
  await expect(hero.getByText('Free step today: skip optional incense or agarbatti indoors.')).toBeVisible();

  // Grounded question.
  await page.getByRole('link', { name: 'Ask', exact: true }).click();
  await page.getByRole('button', { name: 'Paudhe se dhuaan saaf?' }).click();
  await expect(page.getByText(/houseplants clean room air far too slowly/)).toBeVisible();

  // RWA notice preview from public facts.
  await page.getByRole('link', { name: 'RWA notice' }).click();
  await page.getByRole('button', { name: 'Draft preview' }).click();
  await expect(page.getByText(/Historical replay: this notice describes a past day/)).toBeVisible();
  await expect(page.getByText(/188 µg\/m³ of PM2\.5 for 12:00–13:00/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy notice' })).toBeVisible();

  // Emergency: a burning angithi pre-empts everything (the tile unmounts as Help opens).
  await page.getByRole('link', { name: 'Household' }).click();
  await page.getByLabel('Angithi / charcoal').click();
  const alert = page.getByRole('alert');
  await expect(alert).toBeFocused();
  await expect(alert).toContainText('Move everyone into fresh air now. Call 112 from outside.');
  await expect(alert.getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');

  // Offline return (R31): shell, saved replay and Help come from the service worker.
  await today(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await today(page);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText(/You are offline/).first()).toBeVisible();
  await expect(page.getByText(/Archived observation · 12 Nov 2026/)).toBeVisible();
  await page.goto('/#/help');
  await expect(
    page.getByText(
      'Move everyone into fresh air now. Call 112 from outside. Stay out until emergency responders say it is safe to return.',
    ),
  ).toBeVisible();
  const cached = await page.evaluate(async () => {
    const urls: string[] = [];
    for (const key of await caches.keys()) {
      const cache = await caches.open(key);
      for (const request of await cache.keys()) urls.push(new URL(request.url).pathname);
    }
    return urls;
  });
  expect(cached).toContain('/v1/replay');
  expect(cached.some((u) => u.startsWith('/v1/plan') || u.startsWith('/v1/ai'))).toBe(false);
  await context.setOffline(false);
});
