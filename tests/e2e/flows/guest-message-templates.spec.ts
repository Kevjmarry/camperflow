import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { TEMPLATE_BLOCKS, TEMPLATE_KEYS, blockProblems, protectBlocks, renderBody, renderSubject, restoreBlocks } from '../../../lib/guestMessages/templates';
import { pickupReminderParts } from '../../../lib/booking/pickupReminder';
import { readFileSync } from 'fs';
import { join } from 'path';

// Whole-e-mail editor (Kevin, 2026-12-22; migration 211): the booking e-mails (request received,
// approved, declined) can be rewritten whole, subject included. Locked lines (booking details,
// 48-hour hold, T&C note, staff note, check-in link) can be moved, not removed. Shows as typed,
// saves by itself, other languages translated (translation replaced in the browser here).
// Demo companies only; the e-mail's setting is put back afterwards.

test.describe('template rules', () => {
  test('blocks filled, empty block takes its line, missing block added at the end, doubled shown once', () => {
    const values = { customer_name: 'Anna', company_name: 'Alpine', vehicle_name: 'Van' };
    const out = renderBody('request_approved', 'Hi {customer_name},\n\nYes!\n\n[[details]]\n\n[[note]]\n\nBye\n{company_name}', values,
      { details: 'Vehicle: Van', note: null, checkin: 'Check in\nhttps://x' });
    expect(out).toBe('Hi Anna,\n\nYes!\n\nVehicle: Van\n\nBye\nAlpine\n\nCheck in\nhttps://x');
    expect(renderBody('request_declined', '[[note]]\nA\n[[note]]', {}, { note: 'N' })).toBe('N\nA');
    expect(renderSubject('Booking at  {company_name}', values)).toBe('Booking at Alpine');
  });
  test('problems: missing and doubled; a block written inside a sentence does not count', () => {
    expect(blockProblems('request_received', '[[details]]\n[[hold]]\n[[terms]]')).toEqual({ missing: [], doubled: [] });
    expect(blockProblems('request_received', 'see [[details]] here\n[[hold]]\n[[hold]]')).toEqual({ missing: ['details', 'terms'], doubled: ['hold'] });
  });
  test('blocks survive translation as curly-brace words', () => {
    const s = 'Hi\n\n[[details]]\n\n[[hold]]';
    expect(protectBlocks(s)).toBe('Hi\n\n{block_details}\n\n{block_hold}');
    expect(restoreBlocks(protectBlocks(s))).toBe(s);
  });
});

// PR 2: every guest e-mail. CamperFlow's own text has each locked line once, and an unedited
// e-mail is sent exactly as before (pickup reminder checked line by line).
test('every e-mail: its text holds each locked line once; block labels in all 5 languages', () => {
  const blocks = new Set(Object.values(TEMPLATE_BLOCKS).flat());
  for (const lang of ['en', 'sk', 'cs', 'pl', 'de']) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${lang}.json`), 'utf8')).guestMessages.blocks as Record<string, string>;
    for (const b of blocks) expect(m[b], `${lang} blocks.${b}`).toBeTruthy();
  }
  const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', 'en.json'), 'utf8')).pickupReminderEmail as Record<string, string>;
  const t = (k: string, v: Record<string, string> = {}) => m[k].replace(/\{(\w+)\}/g, (_, n) => v[n] ?? `{${n}}`);
  const parts = pickupReminderParts(t, {
    guestName: 'Eva', companyName: 'Alpine', vehicleName: 'Van 1', pickupDate: '12 June 2030', pickupTime: '10:00',
    address: 'Main 1', phone: '+421 900', tripUrl: 'https://x/trip', checkinUrl: null, bookingNumber: 'B-1',
  });
  expect(blockProblems('pickup_reminder', parts.body)).toEqual({ missing: [], doubled: [] });
  const out = renderBody('pickup_reminder', parts.body, parts.values, parts.blocks);
  expect(out.startsWith(t('greeting', { name: 'Eva' }))).toBe(true);
  expect(out).toContain('10:00');
  expect(out).toContain('https://x/trip');
  expect(out).not.toMatch(/\n{3}|\[\[|\{\w+\}/); // no gap left by the empty check-in block, nothing unfilled
});

test('preview: every e-mail comes with its template, each locked line in it once', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/en/staff/settings/messages');
  await expect(page.getByTestId('gm-group-email')).toBeVisible({ timeout: 60_000 });
  for (const key of TEMPLATE_KEYS) {
    for (const l of ['sk', 'en']) {
      const p = await (await page.request.get(`/api/staff/guest-messages/preview?key=${key}&locale=${l}`)).json();
      expect(p.template?.key, `${key} ${l}`).toBe(key);
      expect(blockProblems(key, p.template.defaultBody), `${key} ${l}`).toEqual({ missing: [], doubled: [] });
      expect(p.text, `${key} ${l}`).not.toMatch(/\[\[|\{\w+\}/);
    }
  }
});

test.describe('editor (211)', () => {
  test.describe.configure({ mode: 'serial' });
  const KEY = 'request_declined';
  let db: SupabaseClient;
  let before: Record<string, unknown> | null = null;
  let companyName = '';
  const row = async () => (await db.from('guest_message_settings')
    .select('subject_sk, body_sk, body_en, body_de, auto_langs').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).maybeSingle()).data;

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
    const [{ data: s }, { data: c }, { data }] = await Promise.all([
      db.from('company_settings').select('name').eq('id', DEMO_COMPANY_ID).single(),
      db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single(),
      db.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY).maybeSingle(),
    ]);
    companyName = String(s?.name ?? '').trim() || String(c?.name ?? '');
    before = data;
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
  });
  test.afterAll(async () => {
    if (!db) return;
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', KEY);
    if (before) await db.from('guest_message_settings').upsert(before, { onConflict: 'company_id,message_key' });
  });

  test('database: subject and text limits', async () => {
    const long = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, body_en: 'x'.repeat(2001) }, { onConflict: 'company_id,message_key' });
    expect(long.error).not.toBeNull();
    const subj = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: KEY, subject_en: 'x'.repeat(201) }, { onConflict: 'company_id,message_key' });
    expect(subj.error).not.toBeNull();
  });

  test('rewrite the whole e-mail: live, saved, translated; a locked line cannot be dropped; reset', async ({ page }) => {
    test.setTimeout(180_000);
    await page.route('**/api/staff/translate', async (route) => {
      const b = route.request().postDataJSON() as { targets: string[]; texts: string[] };
      const translations = Object.fromEntries(b.targets.map((l) => [l, b.texts.map((s) => `[${l}] ${s}`)]));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ translations }) });
    });
    await page.goto('/en/staff/settings/messages');
    await page.getByTestId('gm-lang-sk').click();
    await page.getByTestId(`gm-preview-${KEY}`).click();
    const body = page.getByTestId(`gm-body-${KEY}`);
    const box = page.getByTestId(`gm-whole-${KEY}`);
    await expect(box).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(`gm-how-${KEY}`)).toBeVisible();
    // CamperFlow's text is there to start from, with the locked line.
    await expect(box).toHaveValue(/⟦Your note⟧/);
    await expect(page.getByTestId(`gm-reset-${KEY}`)).toHaveCount(0);

    // Rewritten: shows in the e-mail at once, then saved and translated (the locked line kept).
    await box.fill('Ahoj {customer_name},\n\nžiaľ, termín je obsadený.\n\n⟦Your note⟧\n\nS pozdravom\n{company_name}');
    // Slovak greeting (216): "p. {surname}" in place of the full name.
    await expect(body.getByTestId('gm-text')).toContainText('Ahoj p. Nováková,');
    await expect(body.getByTestId('gm-text')).toContainText('S pozdravom');
    await expect.poll(row, { timeout: 30_000 }).toMatchObject({
      body_sk: 'Ahoj {customer_name},\n\nžiaľ, termín je obsadený.\n\n[[note]]\n\nS pozdravom\n{company_name}',
      body_en: '[en] Ahoj {customer_name},\n\nžiaľ, termín je obsadený.\n\n[[note]]\n\nS pozdravom\n{company_name}',
      auto_langs: ['en', 'cs', 'pl', 'de'],
    });

    // Subject too.
    await page.getByTestId(`gm-subject-input-${KEY}`).fill('Odpoveď od {company_name}');
    await expect(body.getByTestId('gm-subject')).toHaveText(`Odpoveď od ${companyName}`);
    await expect.poll(async () => (await row())?.subject_sk, { timeout: 30_000 }).toBe('Odpoveď od {company_name}');

    // The locked line removed: warned, not saved, "Put it back" brings it back.
    await box.fill('Ahoj {customer_name}, bez poznámky.');
    await expect(page.getByTestId(`gm-blocks-${KEY}`)).toBeVisible();
    await page.waitForTimeout(3000);
    expect((await row())?.body_sk).toContain('[[note]]');
    await page.getByTestId(`gm-putback-${KEY}-note`).click();
    await expect(page.getByTestId(`gm-blocks-${KEY}`)).toHaveCount(0);
    await expect.poll(async () => (await row())?.body_sk, { timeout: 30_000 }).toBe('Ahoj {customer_name}, bez poznámky.\n\n[[note]]');

    // German changed by hand is kept when the Slovak text changes again.
    await page.getByTestId('gm-lang-de').click();
    await expect(box).toHaveValue(/^\[de\]/, { timeout: 30_000 });
    await box.fill('Hallo {customer_name}\n\n⟦Your note⟧');
    await expect.poll(async () => (await row())?.body_de, { timeout: 30_000 }).toBe('Hallo {customer_name}\n\n[[note]]');
    await page.getByTestId('gm-lang-sk').click();
    await box.fill('Dobrý deň {customer_name}\n\n⟦Your note⟧');
    await expect.poll(row, { timeout: 30_000 }).toMatchObject({
      body_sk: 'Dobrý deň {customer_name}\n\n[[note]]', body_en: '[en] Dobrý deň {customer_name}\n\n[[note]]', body_de: 'Hallo {customer_name}\n\n[[note]]',
    });
    await test.info().attach(`whole e-mail editor (${test.info().project.name})`, { body: await page.getByTestId(`gm-row-${KEY}`).screenshot(), contentType: 'image/png' });

    // Reset (asks once more): every language back to CamperFlow's text.
    await page.getByTestId(`gm-reset-${KEY}`).click();
    await page.getByTestId(`gm-reset-${KEY}`).click();
    await expect.poll(row, { timeout: 30_000 }).toMatchObject({ subject_sk: null, body_sk: null, body_en: null, body_de: null, auto_langs: [] });
    // CamperFlow's own Slovak text also opens with "Dobrý deň," (with a comma): check the own line is gone.
    // Slovak greeting (216): the own line read "Dobrý deň p. Nováková" (no comma).
    await expect(body.getByTestId('gm-text')).not.toContainText('Dobrý deň p. Nováková\n', { timeout: 30_000 });
    await expect(body.getByTestId('gm-text')).toContainText('Dobrý deň, p. Nováková,', { timeout: 30_000 });
    await expect(box).toHaveValue(/⟦Your note⟧/, { timeout: 30_000 });
  });
});
