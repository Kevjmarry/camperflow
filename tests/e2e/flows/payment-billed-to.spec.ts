import { test, expect } from '@playwright/test';
import { billedToLines } from '../../../lib/payments/billedTo';

// "Billed to / Odberateľ" (Kevin 2026-12-23): the payment request e-mail (and its reminder) names who
// the pro forma is for, from the booking's renter details: a private guest's address, or a company's
// name, IČO, DIČ, IČ DPH and address. Nothing beyond the name: no block. The company's "please issue the
// tax invoice" e-mail gets the same lines. Read-only: nothing is saved.

const LABELS = { ico: 'IČO', dic: 'DIČ', icDph: 'IČ DPH' };

test('the lines: private guest, company, nothing to show', () => {
  expect(billedToLines({ renter_type: 'individual', full_name: 'Jana Nováková', street: 'Hlavná 1', postal_code: '811 01', city: 'Bratislava', country: 'Slovensko' }, 'J. N.', LABELS))
    .toEqual(['Jana Nováková', 'Hlavná 1', '811 01 Bratislava', 'Slovensko']);
  // No renter name: the booking's name.
  expect(billedToLines({ renter_type: 'individual', street: 'Hlavná 1', city: 'Bratislava' }, 'Peter Titka', LABELS))
    .toEqual(['Peter Titka', 'Hlavná 1', 'Bratislava']);
  expect(billedToLines({
    renter_type: 'company', full_name: 'Ján Borko', company_name: 'PATRICIUS s.r.o.', company_ico: '12345678', company_dic: '2020123456',
    company_ic_dph: 'SK2020123456', street: 'Nám. Padlých hrdinov 157/1', postal_code: '900 28', city: 'Ivanka pri Dunaji', country: 'Slovensko',
  }, 'Ján Borko', LABELS)).toEqual([
    'PATRICIUS s.r.o.', 'IČO: 12345678', 'DIČ: 2020123456', 'IČ DPH: SK2020123456', 'Nám. Padlých hrdinov 157/1', '900 28 Ivanka pri Dunaji', 'Slovensko',
  ]);
  // A company without IDs or address still shows its name (it is who the pro forma is for).
  expect(billedToLines({ renter_type: 'company', company_name: 'TECHMAT s.r.o.' }, 'X', LABELS)).toEqual(['TECHMAT s.r.o.']);
  // Only a name, or no renter details: no block.
  expect(billedToLines({ renter_type: 'individual', full_name: 'Jana Nováková', street: ' ', city: '' }, null, LABELS)).toBeNull();
  expect(billedToLines(null, 'Jana', LABELS)).toBeNull();
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('Guest messages preview: the payment request shows the block, in English and Slovak', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/en/staff/settings/messages');
  await expect(page.getByTestId('gm-group-email')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('gm-lang-en').click();
  await page.getByTestId('gm-preview-payment_request').click();
  const text = page.getByTestId('gm-body-payment_request').getByTestId('gm-text');
  await expect(text).toContainText('Billed to', { timeout: 30_000 });
  await expect(text).toContainText('Hlavná 12');
  await expect(text).toContainText('811 01 Bratislava');
  await page.getByTestId('gm-lang-sk').click();
  await expect(text).toContainText('Odberateľ', { timeout: 30_000 });
  await test.info().attach(`payment request with billed to (${test.info().project.name})`, { body: await page.getByTestId('gm-row-payment_request').screenshot(), contentType: 'image/png' });
});
