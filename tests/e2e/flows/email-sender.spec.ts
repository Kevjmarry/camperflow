import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { withSender } from '../../../lib/email/send';

// E-mails from the company's own address (migration 217). Previews run with EMAIL_DRY_RUN, so the
// Resend domain calls are simulated (sample records; "Verify" succeeds). Demo companies only: the
// test domain is a reserved .example one, unique per run, and is removed again at the end.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const DOMAIN = `e2e-${RUN}.example`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('only CamperFlow\'s address is swapped, the display name stays', () => {
  const platform = (process.env.EMAIL_FROM ?? 'noreply@camperflow.io').replace(/^.*<|>.*$/g, '');
  expect(withSender(`Epic Vans <${platform}>`, 'info@epicvans.sk')).toBe('Epic Vans <info@epicvans.sk>');
  expect(withSender(platform, 'info@epicvans.sk')).toBe('info@epicvans.sk');
  expect(withSender('Other <someone@else.test>', 'info@epicvans.sk')).toBe('Other <someone@else.test>');
  expect(withSender(`Epic Vans <${platform}>`, null)).toBe(`Epic Vans <${platform}>`);
});

test('the sender API: login needed, own domain only', async ({ page, playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const out = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await out.get('/api/staff/company/email-sender')).status()).toBe(401);
  expect((await out.post('/api/staff/company/email-sender', { data: { action: 'save', address: `a@${DOMAIN}` } })).status()).toBe(401);
  await out.dispose();

  await page.goto(`/${LOCALE}/staff/company`);
  for (const address of ['not-an-address', 'info@camperflow.io', 'x@mail.camperflow.io', 'a@b']) {
    const r = await page.request.post('/api/staff/company/email-sender', { data: { action: 'save', address } });
    expect(r.status(), address).toBe(400);
  }
});

test('set an address, see the DNS records, verify, then go back to CamperFlow\'s address', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company`);
  try {
  await page.getByTestId('company-tab-reminders').click({ timeout: 60_000 });
  const section = page.getByTestId('email-sender');
  await expect(section).toBeVisible();
  await section.getByTestId('email-sender-address').fill(`Info@${DOMAIN}`);
  await section.getByTestId('email-sender-save').click();
  await expect(section.getByTestId('email-sender-status')).toHaveAttribute('data-status', 'pending', { timeout: 30_000 });
  await expect(section.getByTestId('email-sender-records').locator('tbody tr')).toHaveCount(3);

  // A manager can't mark it verified, move it to another domain or delete the row directly.
  const forged = await db.from('company_email_senders').update({ status: 'verified', verified_at: new Date().toISOString() }).eq('company_id', DEMO_COMPANY_ID);
  expect(forged.error).toBeNull();
  const { data: still } = await db.from('company_email_senders').select('status, verified_at, address').eq('company_id', DEMO_COMPANY_ID).single();
  expect(still!.status).toBe('pending');
  expect(still!.verified_at).toBeNull();
  expect(still!.address).toBe(`info@${DOMAIN}`);
  const moved = await db.from('company_email_senders').update({ domain: `other-${DOMAIN}`, address: `a@other-${DOMAIN}` }).eq('company_id', DEMO_COMPANY_ID);
  expect(moved.error).not.toBeNull();
  await db.from('company_email_senders').delete().eq('company_id', DEMO_COMPANY_ID);
  const { data: kept } = await db.from('company_email_senders').select('company_id').eq('company_id', DEMO_COMPANY_ID);
  expect(kept).toHaveLength(1);
  // Not verified yet: the e-mail routes still get no company address.
  const { data: none } = await db.rpc('company_email_sender', { p_company_id: DEMO_COMPANY_ID });
  expect(none).toBeNull();

  await section.getByTestId('email-sender-verify').click();
  await expect(section.getByTestId('email-sender-status')).toHaveAttribute('data-status', 'verified', { timeout: 30_000 });
  await expect(section.getByTestId('email-sender-records')).toHaveCount(0);
  const { data: addr } = await db.rpc('company_email_sender', { p_company_id: DEMO_COMPANY_ID });
  expect(addr).toBe(`info@${DOMAIN}`);

  await section.getByTestId('email-sender-remove').click();
  await expect(section.getByTestId('email-sender-status')).toHaveCount(0, { timeout: 30_000 });
  await expect(section.getByTestId('email-sender-address')).toHaveValue('');
  const { data: gone } = await db.rpc('company_email_sender', { p_company_id: DEMO_COMPANY_ID });
  expect(gone).toBeNull();
  } finally {
    // Back to CamperFlow's address, whatever happened above.
    await page.request.delete('/api/staff/company/email-sender').catch(() => null);
  }
});
