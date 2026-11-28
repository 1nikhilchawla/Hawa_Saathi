import { expect, test, type Page } from '@playwright/test';

async function exampleToday(page: Page) {
  // A reload clears in-memory household state (including a past emergency), so load the example.
  await page.goto('/#/today');
  await page.reload();
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
}

test('E01 onboarding, example household, receipts, constraint, pin, swaps, RWA, emergency exit and offline return', async ({
  page,
  context,
}) => {
  // First visit: a blank setup with nothing chosen, and the example option.
  await page.goto('/#/profile');
  await expect(page.getByRole('heading', { level: 1, name: 'My household' })).toBeVisible();
  await expect(page.locator('.topbar').getByText(/Recorded on 12 Nov 2026/)).toBeVisible();
  await expect(page.getByLabel('Locality')).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await page.goto('/#/today');
  await expect(page.getByRole('heading', { level: 2, name: 'Set up your household first' })).toBeVisible();
  await page.getByRole('button', { name: 'Try an example household' }).click();

  // Example household on the recorded day: banner, station hero, ranked window and the two receipts.
  const hero = page.getByRole('region', { name: 'Your best move today' });
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();
  await expect(page.getByText(/Example household — replace with yours/)).toBeVisible();
  await expect(page.getByText('CPCB/DPCC station · 12 Nov 2026', { exact: true }).first()).toBeVisible();
  const station = page.getByRole('region', { name: 'PM2.5 at the station' });
  await expect(station).toContainText('Showing recorded readings from 12 Nov 2026 · live station feed not connected');
  await expect(page.getByRole('region', { name: 'Regional model (CAMS) · not a station reading' })).toBeVisible();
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
  await page.getByRole('button', { name: 'Paudhe se dhuaan saaf hota hai kya?' }).click();
  await expect(page.getByText(/houseplants clean room air far too slowly/)).toBeVisible();
  await expect(page.getByText('Checked answer')).toBeVisible();

  // RWA notice preview from ticked public facts.
  await page.getByRole('link', { name: 'RWA notice' }).click();
  await page.getByLabel('Locality').selectOption('anand_vihar');
  await page.getByRole('button', { name: 'Draft notice' }).click();
  await expect(page.getByText(/Recorded on a past day: this notice describes that day/)).toBeVisible();
  // F8: the notice uses Today's reading rule, so its hour follows the clock on the recorded day.
  await expect(
    page.getByText(
      /The Anand Vihar station recorded \d+(?:\.\d+)? µg\/m³ of PM2\.5 for \d{2}:00–\d{2}:00, 12 Nov 2026, the latest hour on record at or before this time of day\./,
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy notice' })).toBeVisible();

  // A hazard typed into Ask goes straight to Help.
  await page.getByRole('link', { name: 'Ask', exact: true }).click();
  await page.getByLabel('Your question').fill('kamre mein angeethi jal rahi hai, sabko chakkar aa raha hai');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Move everyone into fresh air now.');

  // Emergency from the family's own answers, then the confirmed exit.
  await page.getByRole('link', { name: 'Household' }).click();
  await page.getByRole('button', { name: 'Enter my details' }).click();
  await page.getByLabel('Locality').selectOption('karkarduma');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Angithi / charcoal').click();
  const alert = page.getByRole('alert');
  await expect(alert.getByRole('heading', { level: 2 })).toBeFocused();
  await expect(alert).toContainText('Move everyone into fresh air now. Call 112 from outside.');
  await expect(alert.getByRole('link', { name: /Call 112/ })).toHaveAttribute('href', 'tel:112');
  await page.getByRole('button', { name: 'Leave safety help' }).click();
  await expect(page.getByLabel(/Not sure/)).toBeChecked();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(alert.getByRole('heading', { level: 2 })).toBeFocused();
  await page.getByRole('button', { name: 'Leave safety help' }).click();
  await page.getByLabel('Yes').check();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'My household' })).toBeVisible();

  // Offline return (R31): shell, the saved example plan and Help come from the service worker.
  await exampleToday(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await exampleToday(page);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await expect(page.getByText(/You are offline/).first()).toBeVisible();
  await expect(page.getByText('CPCB/DPCC station · 12 Nov 2026', { exact: true }).first()).toBeVisible();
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
