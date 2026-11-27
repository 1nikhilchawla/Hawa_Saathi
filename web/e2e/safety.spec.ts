import { expect, test } from '@playwright/test';

test('S08_wizard_cannot_clear_emergency: only Leave safety help → Yes ends an alert', async ({ page }) => {
  await page.goto('/#/today');
  await page.reload();
  await page.getByRole('button', { name: 'Try an example household' }).click();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toBeVisible();

  // A fire typed into Ask goes to Help.
  await page.getByRole('link', { name: 'Ask', exact: true }).click();
  await page.getByLabel('Your question').fill('ghar mein aag lagi hai, saans nahi aa rahi');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Get everyone out of the building now.');

  // "Not sure" keeps help on screen.
  await page.getByRole('button', { name: 'Leave safety help' }).click();
  await expect(page.getByLabel(/Not sure/)).toBeChecked();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(alert).toBeVisible();

  // The household wizard cannot lower it: safe answers and "Build my plan" leave planning paused.
  await page.getByRole('link', { name: 'Household' }).first().click();
  await page.getByRole('button', { name: 'Enter my details' }).click();
  await expect(page.getByText(/Safety help is active/)).toBeVisible();
  await page.getByLabel('Locality').selectOption('anand_vihar');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByLabel('Nothing is burning indoors').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Build my plan' }).click();
  await expect(page.getByText('Planning is paused for safety.')).toBeVisible();
  await expect(page.getByRole('article', { name: 'Air you breathe' })).toHaveCount(0);
  await page.goto('/#/help');
  await expect(page.getByRole('alert')).toContainText('Get everyone out of the building now.');

  // Only the explicit Yes ends it.
  await page.getByRole('button', { name: 'Leave safety help' }).click();
  await page.getByLabel('Yes').check();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the server does not announce itself (no Server header)', async ({ request }) => {
  const response = await request.get('/healthz');
  expect(response.ok()).toBe(true);
  expect(response.headers()['server']).toBeUndefined();
  expect(response.headers()['x-content-type-options']).toBe('nosniff');
});
