import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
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
  // The Vercel preview pass is needed, or Vercel's own login page answers (200) instead of CamperFlow.
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const anon = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  const res = await anon.get('/api/staff/guest-messages/preview?key=invoice&locale=en');
  expect(res.status()).toBe(401);
  expect(await res.json()).toEqual({ error: 'unauthorized' });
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

// ── Part 2 (migration 203): own text and "Send automatically" ─────────────────────────────────
// Uses the voucher payment e-mail (no other test depends on it being sent) and puts back what was there.
test.describe('own text and switch (203)', () => {
  test.describe.configure({ mode: 'serial' });
  const KEY = 'voucher_payment';
  const OWN = 'E2E vlastny text pre {customer_name} od {company_name}.';
  let before: Record<string, unknown> | null = null;

  test.beforeAll(async () => {
    const { data } = await db.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).maybeSingle();
    before = data;
  });
  test.afterAll(async () => {
    if (!db) return;
    if (before) await db.from('guest_message_settings').upsert(before, { onConflict: 'company_id,message_key' });
    else await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
  });

  test('database: own company only, limits, button e-mails cannot be switched off, nothing for visitors', async () => {
    const ok = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, auto_send: false, text_sk: OWN }, { onConflict: 'company_id,message_key' });
    expect(ok.error).toBeNull();
    // The payment reminder is a button: it cannot be switched off.
    const btn = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: 'payment_reminder', auto_send: false }, { onConflict: 'company_id,message_key' });
    expect(btn.error).not.toBeNull();
    const long = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, auto_send: false, text_en: 'x'.repeat(1001) }, { onConflict: 'company_id,message_key' });
    expect(long.error).not.toBeNull();
    const unknown = await db.from('guest_message_settings').insert({ company_id: DEMO_COMPANY_ID, message_key: 'nope' });
    expect(unknown.error).not.toBeNull();
    // Another company: refused by RLS (Demo B / Alpine is the other demo company).
    const other = DEMO_COMPANY_ID === 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2' ? 'e2eb0000-0000-4000-8000-00000000000b' : 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2';
    const cross = await db.from('guest_message_settings').insert({ company_id: other, message_key: 'invoice', text_en: 'E2E cross' });
    expect(cross.error).not.toBeNull();

    const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
    const read = await anon.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID);
    expect(read.error !== null || (read.data ?? []).length === 0).toBe(true);
    // The widget's reader: nothing for an order that doesn't exist (or a wrong token).
    const none = await anon.rpc('get_order_guest_message', { p_kind: 'voucher', p_id: crypto.randomUUID(), p_token: null, p_key: KEY });
    expect(none.error).toBeNull();
    expect(none.data).toEqual({ ok: false });
    const wrongKey = await anon.rpc('get_order_guest_message', { p_kind: 'request', p_id: crypto.randomUUID(), p_token: crypto.randomUUID(), p_key: 'invoice' });
    expect(wrongKey.data).toEqual({ ok: false });
  });

  test('preview shows the own text in its language only, filled in', async ({ page }) => {
    await page.goto('/en/staff/settings/messages');
    await expect(page.getByTestId('gm-group-email')).toBeVisible({ timeout: 60_000 });
    const sk = await (await page.request.get(`/api/staff/guest-messages/preview?key=${KEY}&locale=sk`)).json();
    expect(sk.text).toContain(`E2E vlastny text pre Jana Nováková od ${companyName}.`);
    const en = await (await page.request.get(`/api/staff/guest-messages/preview?key=${KEY}&locale=en`)).json();
    expect(en.text).not.toContain('E2E vlastny text');
  });

  test('page: switch and own text shown; a manager switches it back on and saves', async ({ page }) => {
    await page.goto('/en/staff/settings/messages');
    await page.getByTestId('gm-lang-sk').click();
    await page.getByTestId(`gm-preview-${KEY}`).click();
    const body = page.getByTestId(`gm-body-${KEY}`);
    await expect(body.getByTestId('gm-off-badge')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`gm-own-${KEY}`)).toHaveValue(OWN);
    const auto = page.getByTestId(`gm-auto-${KEY}`);
    await expect(auto).not.toBeChecked();
    await auto.check(); // saves by itself (no Save button since 211)
    await expect(page.getByTestId(`gm-save-${KEY}`)).toHaveCount(0);
    await expect(page.getByTestId(`gm-msg-${KEY}`)).toHaveText('Saved.', { timeout: 30_000 });
    await expect.poll(async () => (await db.from('guest_message_settings').select('auto_send, text_sk').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).single()).data)
      .toEqual({ auto_send: true, text_sk: OWN });
    await expect(body.getByTestId('gm-off-badge')).toHaveCount(0);
    // Button e-mails have no switch, only the own text.
    await page.getByTestId('gm-preview-invoice').click();
    await expect(page.getByTestId('gm-own-invoice')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId('gm-auto-invoice')).toHaveCount(0);
  });
});

// ── 2026-12-22 (migration 211): text shows as typed, saves by itself, other languages translated ──
// The translation service is replaced in the browser by a fixed answer, so the test does not
// depend on OpenAI. Uses the voucher payment e-mail and puts back what was there.
test.describe('own text: live, saved by itself, translated (211)', () => {
  test.describe.configure({ mode: 'serial' });
  const KEY = 'voucher_payment';
  let before: Record<string, unknown> | null = null;
  const row = async () => (await db.from('guest_message_settings')
    .select('text_sk, text_en, text_cs, text_pl, text_de, auto_langs').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).maybeSingle()).data;

  test.beforeAll(async () => {
    const { data } = await db.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).maybeSingle();
    before = data;
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
  });
  test.afterAll(async () => {
    if (!db) return;
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
    if (before) await db.from('guest_message_settings').upsert(before, { onConflict: 'company_id,message_key' });
  });

  test('database: auto_langs takes guest languages only', async () => {
    const bad = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, auto_langs: ['fr'] }, { onConflict: 'company_id,message_key' });
    expect(bad.error).not.toBeNull();
    const ok = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, auto_langs: ['en', 'de'] }, { onConflict: 'company_id,message_key' });
    expect(ok.error).toBeNull();
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
  });

  test('typing shows in the e-mail straight away, saves, translates; hand-changed language kept; clearing removes the translations', async ({ page }) => {
    test.setTimeout(180_000);
    let calls = 0;
    await page.route('**/api/staff/translate', async (route) => {
      calls += 1;
      const b = route.request().postDataJSON() as { source: string; targets: string[]; texts: string[] };
      const translations = Object.fromEntries(b.targets.map((l) => [l, [`[${l}] ${b.texts[0]}`]]));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translations }) });
    });
    await page.goto('/en/staff/settings/messages');
    await page.getByTestId('gm-lang-sk').click();
    await page.getByTestId(`gm-preview-${KEY}`).click();
    const body = page.getByTestId(`gm-body-${KEY}`);
    await expect(body.getByTestId('gm-text')).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`gm-how-${KEY}`)).toBeVisible();
    const own = page.getByTestId(`gm-own-${KEY}`);

    // Shown in the e-mail as it is typed, placeholders filled in, before anything is saved.
    await own.fill('E2E zivy text od {company_name}');
    await expect(body.getByTestId('gm-text')).toContainText(`E2E zivy text od ${companyName}`);
    // Saved by itself, then the other four languages translated.
    await expect.poll(row, { timeout: 30_000 }).toEqual({
      text_sk: 'E2E zivy text od {company_name}', text_en: '[en] E2E zivy text od {company_name}', text_cs: '[cs] E2E zivy text od {company_name}',
      text_pl: '[pl] E2E zivy text od {company_name}', text_de: '[de] E2E zivy text od {company_name}', auto_langs: ['en', 'cs', 'pl', 'de'],
    });
    await expect(page.getByTestId(`gm-msg-${KEY}`)).toContainText('EN, CS, PL, DE');
    await expect(page.getByTestId(`gm-tag-${KEY}`)).toHaveAttribute('data-tag', 'original');

    // English shows the translation in the e-mail and is marked as translated.
    await page.getByTestId('gm-lang-en').click();
    await expect(own).toHaveValue('[en] E2E zivy text od {company_name}');
    await expect(body.getByTestId('gm-text')).toContainText(`[en] E2E zivy text od ${companyName}`, { timeout: 30_000 });
    await expect(page.getByTestId(`gm-tag-${KEY}`)).toHaveAttribute('data-tag', 'auto');
    // Changed by hand: kept from now on.
    await own.fill('E2E hand text');
    await expect(body.getByTestId('gm-text')).toContainText('E2E hand text');
    await expect.poll(async () => (await row())?.auto_langs, { timeout: 30_000 }).toEqual(['cs', 'pl', 'de']);
    await expect(page.getByTestId(`gm-tag-${KEY}`)).toHaveAttribute('data-tag', 'hand');

    // A new Slovak text: translated again, except the English changed by hand.
    await page.getByTestId('gm-lang-sk').click();
    await own.fill('E2E druhy text');
    await expect.poll(row, { timeout: 30_000 }).toEqual({
      text_sk: 'E2E druhy text', text_en: 'E2E hand text', text_cs: '[cs] E2E druhy text',
      text_pl: '[pl] E2E druhy text', text_de: '[de] E2E druhy text', auto_langs: ['cs', 'pl', 'de'],
    });

    // "Translate again" puts English back to a translation.
    await page.getByTestId('gm-lang-en').click();
    await page.getByTestId(`gm-again-${KEY}`).click();
    await expect(own).toHaveValue('[en] E2E druhy text', { timeout: 30_000 });
    await expect.poll(async () => (await row())?.auto_langs, { timeout: 30_000 }).toEqual(['en', 'cs', 'pl', 'de']);
    await own.fill('E2E hand text');
    await expect.poll(async () => (await row())?.text_en, { timeout: 30_000 }).toBe('E2E hand text');

    // Clearing the Slovak text removes it and its translations; the hand-written English stays.
    await page.getByTestId('gm-lang-sk').click();
    await own.fill('');
    await expect(body.getByTestId('gm-text')).not.toContainText('E2E druhy text');
    await expect.poll(row, { timeout: 30_000 }).toEqual({
      text_sk: null, text_en: 'E2E hand text', text_cs: null, text_pl: null, text_de: null, auto_langs: [],
    });
    expect(calls).toBeGreaterThanOrEqual(3);
    await test.info().attach(`guest message editor (${test.info().project.name})`, { body: await page.getByTestId(`gm-row-${KEY}`).screenshot(), contentType: 'image/png' });
  });
});
