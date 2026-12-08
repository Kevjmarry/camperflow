import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { personalise, firstName } from '../../../lib/customers/offer';

// Offer broadcast (migration 143): managers email one offer to ticked clients; every email has an
// unsubscribe link and unsubscribed clients are skipped. Previews run with EMAIL_DRY_RUN, so no
// real email is sent. Demo companies only: three "E2E-Offer-…-<run>" clients, deleted afterwards
// (the send log is append-only and keeps its row).

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const SUBJECT = `E2E offer ${RUN}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
const ids = { a: '', b: '', c: '' };
const tokens = { a: '', c: '' };

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const rows = [
    { key: 'a', full_name: `E2E-Offer-Anna-${RUN}`, email: `e2e-offer-a-${RUN}@example.com` },
    { key: 'b', full_name: `E2E-Offer-Ben-${RUN}`, email: null },
    { key: 'c', full_name: `E2E-Offer-Cleo-${RUN}`, email: `e2e-offer-c-${RUN}@example.com` },
  ] as const;
  for (const r of rows) {
    const res = await db.from('customers').insert({ company_id: DEMO_COMPANY_ID, full_name: r.full_name, email: r.email })
      .select('id, unsubscribe_token').single();
    expect(res.error).toBeNull();
    ids[r.key] = res.data!.id as string;
    if (r.key !== 'b') tokens[r.key] = res.data!.unsubscribe_token as string;
  }
});

test.afterAll(async () => {
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).in('id', Object.values(ids).filter(Boolean));
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test('{name} becomes the first name, or disappears without one', () => {
  expect(personalise('Hi {name}, welcome {name}!', 'Anna')).toBe('Hi Anna, welcome Anna!');
  expect(personalise('Hi {name},\nsee you', '')).toBe('Hi,\nsee you');
  expect(firstName('[?] Anna Maria Novak')).toBe('Anna');
  expect(firstName(null)).toBe('');
});

test('guests unsubscribe with the secret token only; anon reads nothing', async () => {
  const unknown = await anon.rpc('unsubscribe_customer_marketing', { p_token: '00000000-0000-4000-8000-000000000000' });
  expect(unknown.error).toBeNull();
  expect(unknown.data).toBeNull();

  const first = await anon.rpc('unsubscribe_customer_marketing', { p_token: tokens.c });
  expect(first.error).toBeNull();
  expect(typeof first.data).toBe('string');
  const { data: c1 } = await db.from('customers').select('marketing_opt_out_at').eq('id', ids.c).single();
  expect(c1!.marketing_opt_out_at).not.toBeNull();
  // A second click keeps the first time.
  await anon.rpc('unsubscribe_customer_marketing', { p_token: tokens.c });
  const { data: c2 } = await db.from('customers').select('marketing_opt_out_at').eq('id', ids.c).single();
  expect(c2!.marketing_opt_out_at).toBe(c1!.marketing_opt_out_at);

  const sends = await anon.from('customer_offer_sends').select('id').limit(1);
  expect(sends.data ?? []).toHaveLength(0);
  const custs = await anon.from('customers').select('id').eq('id', ids.a);
  expect(custs.data ?? []).toHaveLength(0);
});

test('the offer API: login needed, counts recipients, refuses bad input', async ({ page, playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const out = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await out.post('/api/staff/customers/offer', { data: { customerIds: [ids.a], preview: true } })).status()).toBe(401);
  // One-click unsubscribe endpoint: bad and unknown tokens.
  expect((await out.post('/api/unsubscribe?t=nope')).status()).toBe(400);
  expect((await out.post('/api/unsubscribe?t=00000000-0000-4000-8000-000000000000')).status()).toBe(404);
  await out.dispose();

  await page.goto(`/${LOCALE}/staff/customers`);
  const preview = await page.request.post('/api/staff/customers/offer', { data: { customerIds: [ids.a, ids.b, ids.c], preview: true } });
  expect(preview.status()).toBe(200);
  expect(await preview.json()).toEqual({ recipients: 1, noEmail: 1, optedOut: 1 });

  const many = Array.from({ length: 201 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  expect((await page.request.post('/api/staff/customers/offer', { data: { customerIds: many, preview: true } })).status()).toBe(400);
  const noSubject = await page.request.post('/api/staff/customers/offer', { data: { customerIds: [ids.a], subject: ' ', message: 'x' } });
  expect(noSubject.status()).toBe(400);
  const onlySkipped = await page.request.post('/api/staff/customers/offer', { data: { customerIds: [ids.b, ids.c], subject: 'x', message: 'x' } });
  expect(onlySkipped.status()).toBe(400);
});

test('the send log cannot be forged, changed or deleted', async () => {
  const big = await db.from('customer_offer_sends').insert({ company_id: DEMO_COMPANY_ID, subject: 'x', body: 'x', recipient_count: 201 });
  expect(big.error).not.toBeNull();
  const other = await db.from('customer_offer_sends').insert({ company_id: '00000000-0000-4000-8000-000000000001', subject: 'x', body: 'x', recipient_count: 1 });
  expect(other.error).not.toBeNull();
  const upd = await db.from('customer_offer_sends').update({ subject: 'changed' }).eq('company_id', DEMO_COMPANY_ID);
  expect(upd.error).not.toBeNull();
  const del = await db.from('customer_offer_sends').delete().eq('company_id', DEMO_COMPANY_ID);
  expect(del.error).not.toBeNull();
});

test('pick clients, check recipients and send from the Customers page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('offer-start')).toBeVisible({ timeout: 60_000 });
  await page.locator('input[type="text"]').first().fill(RUN); // only this run's three clients
  await page.getByTestId('offer-start').click();
  await expect(page.getByTestId('offer-help')).toBeVisible();
  // Cleo unsubscribed above: listed, but she can't be ticked (Kevin #7).
  await expect(page.locator(`[data-testid="offer-pick-${ids.c}"]:visible`)).toBeDisabled();
  await expect(page.locator(`[data-testid="customer-optout-${ids.c}"]:visible`)).toBeVisible();
  for (const id of [ids.a, ids.b]) await page.locator(`[data-testid="offer-pick-${id}"]:visible`).check();
  await expect(page.getByTestId('offer-count')).toHaveAttribute('data-count', '2');

  await page.getByTestId('offer-write').click();
  await expect(page.getByTestId('offer-composer')).toBeVisible();
  await expect(page.locator('#offer_message')).toHaveValue(/^Hi \{name\},/);
  await page.locator('#offer_subject').fill(SUBJECT);
  await page.getByTestId('offer-preview').click();
  const check = page.getByTestId('offer-check');
  await expect(check).toHaveAttribute('data-recipients', '1', { timeout: 30_000 });
  await expect(check).toHaveAttribute('data-no-email', '1');
  await expect(check).toHaveAttribute('data-opted-out', '0');

  await page.getByTestId('offer-send').click();
  await expect(page.getByTestId('offer-result')).toHaveAttribute('data-sent', '1', { timeout: 60_000 });
  await expect(page.getByTestId('offer-result')).toHaveAttribute('data-failed', '0');
  await page.getByTestId('offer-done').click();
  await expect(page.getByTestId('offer-composer')).toHaveCount(0);

  const { data: log } = await db.from('customer_offer_sends').select('recipient_count, sent_by').eq('company_id', DEMO_COMPANY_ID).eq('subject', SUBJECT);
  expect(log).toHaveLength(1);
  expect(log![0].recipient_count).toBe(1);
});

test('the unsubscribe page confirms with a button, and the profile shows it', async ({ page }) => {
  await page.goto(`/${LOCALE}/unsubscribe?t=not-a-token`);
  await expect(page.getByTestId('unsubscribe-invalid')).toBeVisible({ timeout: 60_000 });

  await page.goto(`/${LOCALE}/unsubscribe?t=${tokens.a}`);
  // Opening the link alone changes nothing.
  const { data: before } = await db.from('customers').select('marketing_opt_out_at').eq('id', ids.a).single();
  expect(before!.marketing_opt_out_at).toBeNull();
  await page.getByTestId('unsubscribe-confirm').click();
  await expect(page.getByTestId('unsubscribe-done')).toBeVisible({ timeout: 30_000 });
  const { data: after } = await db.from('customers').select('marketing_opt_out_at').eq('id', ids.a).single();
  expect(after!.marketing_opt_out_at).not.toBeNull();

  await page.goto(`/${LOCALE}/staff/customers/${ids.a}`);
  await expect(page.getByTestId('customer-opted-out')).toBeVisible({ timeout: 60_000 });
});
