import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Automatic translation of staff-entered names (fees, packages, extras, categories).
// Preview deployments never call OpenAI: /api/staff/translate answers "[de] text" there, so these
// tests run the real code path without cost. Alpine demo companies only; the fee this spec
// creates is named "E2E-AT-…" and deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
const created: string[] = [];

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.afterAll(async () => {
  if (created.length) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', created);
});

async function feeNames(name: string): Promise<{ id: string; names: Record<string, string> } | null> {
  const { data } = await db.from('booking_charges').select('id, name_i18n').eq('company_id', DEMO_COMPANY_ID).eq('kind', 'fee');
  const row = (data ?? []).find((r) => Object.values(r.name_i18n ?? {}).includes(name));
  return row ? { id: row.id, names: row.name_i18n as Record<string, string> } : null;
}

test('translate API: signed-out callers get 401, bad input gets 400, valid input is translated', async ({ page, playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const anon = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await anon.post('/api/staff/translate', { data: { source: 'en', targets: ['de'], texts: ['Towels'] } })).status()).toBe(401);
  await anon.dispose();

  for (const bad of [
    { source: 'xx', targets: ['de'], texts: ['Towels'] },
    { source: 'en', targets: ['de', 'fr'], texts: ['Towels'] },
    { source: 'en', targets: ['de'], texts: [] },
    { source: 'en', targets: ['de'], texts: ['x'.repeat(2001)] },
    { source: 'en', targets: ['de'], texts: Array.from({ length: 41 }, () => 'x') },
  ]) {
    const res = await page.request.post('/api/staff/translate', { data: bad });
    expect(res.status(), JSON.stringify(bad).slice(0, 80)).toBe(400);
  }

  const ok = await page.request.post('/api/staff/translate', { data: { source: 'en', targets: ['de', 'sk'], texts: ['Towels', ''] } });
  expect(ok.status()).toBe(200);
  const { translations } = await ok.json() as { translations: Record<string, string[]> };
  expect(translations.de).toHaveLength(2);
  expect(translations.sk).toHaveLength(2);
  expect(translations.de[1]).toBe('');
});

test('pricing page: a fee typed in English is translated on save; manual edits are kept; Translate again replaces', async ({ page }) => {
  const name = `E2E-AT-${RUN}`;
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await expect(page.getByTestId('add-fee')).toBeVisible({ timeout: 60_000 });
  await page.waitForLoadState('networkidle', { timeout: 30_000 }).catch(() => {});

  await page.getByTestId('add-fee').click();
  const newCard = page.getByTestId('charge-card-new-fee');
  await newCard.getByTestId('charge-name').fill(name);
  await newCard.getByTestId('charge-amount').fill('15');
  await newCard.getByTestId('charge-save').click();

  // Saved in English, the other four languages filled automatically.
  let row: Awaited<ReturnType<typeof feeNames>> = null;
  await expect.poll(async () => { row = await feeNames(name); return row ? Object.keys(row.names).sort().join(',') : ''; },
    { timeout: 20_000 }).toBe('cs,de,en,pl,sk');
  created.push(row!.id);
  expect(row!.names.en).toBe(name);
  expect(row!.names.de?.trim()).toBeTruthy();
  expect(row!.names.de).not.toBe(name);

  const card = page.getByTestId(`charge-card-${row!.id}`);
  await expect(card.getByTestId('charge-name')).toHaveValue(name, { timeout: 30_000 });

  // A manual German edit survives the next save, even when the English name changes.
  await card.locator('summary').filter({ hasText: 'Other languages' }).click();
  await card.getByTestId('charge-name-de').fill(`Manuell-${RUN}`);
  await card.getByTestId('charge-name').fill(`${name}-v2`);
  await card.getByTestId('charge-save').click();
  await expect(card.getByTestId('charge-msg')).toHaveText('Saved');
  await expect.poll(async () => (await feeNames(`${name}-v2`))?.names.de ?? '', { timeout: 15_000 }).toBe(`Manuell-${RUN}`);

  // "Translate again" asks first, then replaces every other language from English.
  await card.getByTestId('charge-translate-again').click();
  await page.getByTestId('confirm-ok').waitFor({ timeout: 5_000 }).then(() => page.getByTestId('confirm-ok').click(), () => {}); // asks only when other languages exist
  await expect(card.getByTestId('charge-translated')).toHaveAttribute('data-langs', /de/, { timeout: 20_000 });
  await expect(card.getByTestId('charge-name-de')).not.toHaveValue(`Manuell-${RUN}`);
  await card.getByTestId('charge-save').click();
  await expect(card.getByTestId('charge-msg')).toHaveText('Saved');
  await expect.poll(async () => (await feeNames(`${name}-v2`))?.names.de ?? '', { timeout: 15_000 }).not.toBe(`Manuell-${RUN}`);
});
