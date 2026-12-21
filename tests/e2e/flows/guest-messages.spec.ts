import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { GUEST_MESSAGES, GUEST_MESSAGE_LOCALES } from '../../../lib/guestMessages/catalog';

// Guest messages page (Kevin, 2026-12-21): Company settings → Guest messages lists everything a
// guest gets (e-mails, WhatsApp texts, phone notifications) with a preview in each guest language,
// built by the same code that sends it, from a sample booking with the company's van. Read only:
// nothing is sent or stored. Demo companies only.

let db: SupabaseClient;
let companyName = '';
let vanNames: string[] = [];

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const [{ data: s }, { data: c }, { data: v }] = await Promise.all([
    db.from('company_settings').select('name').eq('id', DEMO_COMPANY_ID).single(),
    db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single(),
    db.from('vehicles').select('name').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active'),
  ]);
  companyName = String(s?.name ?? '').trim() || String(c?.name ?? '');
  vanNames = (v ?? []).map((r) => r.name as string);
});

test('preview API: every message in every guest language, from the company\'s own details', async ({ page }) => {
  test.setTimeout(300_000); // 19 messages × 5 languages
  await page.goto('/en/staff/settings/messages'); // staff session cookies for page.request
  await expect(page.getByTestId('gm-group-email')).toBeVisible({ timeout: 60_000 });
  for (const m of GUEST_MESSAGES) {
    for (const l of GUEST_MESSAGE_LOCALES) {
      const res = await page.request.get(`/api/staff/guest-messages/preview?key=${m.key}&locale=${l}`);
      expect(res.status(), `${m.key} ${l}`).toBe(200);
      const p = await res.json();
      if (p.missing === 'review_text') continue; // the company has no review text yet: said on the page
      expect(String(p.text).trim().length, `${m.key} ${l} has text`).toBeGreaterThan(10);
      expect(p.text, `${m.key} ${l}: no unfilled placeholder`).not.toMatch(/\{[a-z_]+\}/);
      if (m.channel === 'email') {
        expect(String(p.subject).length, `${m.key} ${l} subject`).toBeGreaterThan(3);
        if (companyName && m.key !== 'contract_copy') expect(`${p.subject}\n${p.text}`, `${m.key} ${l} names the company`).toContain(companyName);
      }
    }
  }
  // The sample uses the company's own van.
  const req = await (await page.request.get('/api/staff/guest-messages/preview?key=request_received&locale=sk')).json();
  if (vanNames.length) expect(vanNames.some((n) => req.text.includes(n)), 'own van in the sample').toBe(true);
  // Unknown message or language: refused.
  expect((await page.request.get('/api/staff/guest-messages/preview?key=nope&locale=sk')).status()).toBe(400);
  expect((await page.request.get('/api/staff/guest-messages/preview?key=invoice&locale=fr')).status()).toBe(400);
});

test('preview API: not for visitors who are not signed in', async ({ playwright, baseURL }) => {
  const anon = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
  const res = await anon.get('/api/staff/guest-messages/preview?key=invoice&locale=en');
  expect(res.status()).toBe(401);
  await anon.dispose();
});

test('page: groups, preview opens, language switch changes the text; linked from Company settings', async ({ page }) => {
  await page.goto('/en/staff/company');
  await page.getByTestId('company-guest-messages-link').click();
  await expect(page).toHaveURL(/\/en\/staff\/settings\/messages$/, { timeout: 30_000 });
  for (const g of ['email', 'whatsapp', 'push']) await expect(page.getByTestId(`gm-group-${g}`)).toBeVisible();
  await expect(page.locator('[data-testid^="gm-row-"]')).toHaveCount(GUEST_MESSAGES.length);

  await page.getByTestId('gm-lang-en').click();
  await page.getByTestId('gm-preview-request_approved').click();
  const body = page.getByTestId('gm-body-request_approved');
  await expect(body.getByTestId('gm-subject')).toBeVisible({ timeout: 30_000 });
  const en = await body.getByTestId('gm-text').textContent();
  await page.getByTestId('gm-lang-sk').click();
  await expect(body.getByTestId('gm-text')).not.toHaveText(en ?? '', { timeout: 30_000 });

  // WhatsApp: says whether it is the company's own text or the ready one, with the place to edit it.
  await page.getByTestId('gm-preview-wa_pre_arrival').click();
  await expect(page.getByTestId('gm-body-wa_pre_arrival').getByTestId('gm-wa-note')).toContainText('Company → Reminders', { timeout: 30_000 });
  // Opening one closes the other.
  await expect(page.getByTestId('gm-body-request_approved')).toHaveCount(0);
});
