import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createServerClient } from '@supabase/ssr';
import { unzipSync, strFromU8 } from 'fflate';
import { createClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID, requireEnv } from '../fixtures/demo-guard';

// "Get your documents checked by a lawyer" on Terms & contracts: a manager downloads one ZIP with
// the company's own published documents, samples, settings and texts for the lawyer, and copies
// an email in the chosen language. Read-only: nothing is changed. Alpine demo companies only.

const LOCALE = 'en';
let db: SupabaseClient;
let userId = '';
let companyName = '';
let ownTerms = 0;
let ownContracts = 0;

test.describe.configure({ mode: 'serial' });

// The app's install banner can cover buttons near the bottom of the screen; keep it closed.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test.beforeAll(async () => {
  const staff = await demoStaffClient(); // aborts unless the user is in the demo company
  db = staff.client;
  userId = staff.userId;
  companyName = ((await db.from('companies').select('name').eq('id', DEMO_COMPANY_ID).single()).data!.name as string);
  const { data } = await db.from('legal_documents').select('kind, storage_path, template_body')
    .eq('company_id', DEMO_COMPANY_ID).is('retired_at', null);
  ownTerms = (data ?? []).filter((d) => d.kind === 'terms' && d.storage_path).length;
  ownContracts = (data ?? []).filter((d) => d.kind === 'contract' && d.template_body).length;
});

test('the card shows the email in the chosen language with the company name, and the download works', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  const card = page.getByTestId('lawyer-pack');
  await expect(card).toBeVisible({ timeout: 60_000 });

  await card.getByTestId('lawyer-pack-lang').selectOption('en');
  await expect(card.getByTestId('lawyer-pack-subject')).toContainText(`Review of our rental terms and contract – ${companyName}`, { timeout: 30_000 });
  await expect(card.getByTestId('lawyer-pack-body')).toHaveValue(new RegExp(`Kind regards,\\s+${companyName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));

  await card.getByTestId('lawyer-pack-lang').selectOption('de');
  await expect(card.getByTestId('lawyer-pack-subject')).toContainText('Prüfung unserer Mietbedingungen', { timeout: 30_000 });

  await card.getByTestId('lawyer-pack-download').click();
  await expect(card.getByTestId('lawyer-pack-msg')).toHaveAttribute('data-ok', 'true', { timeout: 60_000 });
});

test('the ZIP holds only the company’s own documents, samples, settings and the texts for the lawyer', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  await page.goto(`/${LOCALE}/staff/settings/terms`); // same session cookies for page.request
  const res = await page.request.get('/api/staff/legal/review-pack?locale=en', { timeout: 60_000 });
  expect(res.status()).toBe(200);
  expect(res.headers()['content-type']).toContain('application/zip');
  const files = unzipSync(new Uint8Array(await res.body()));
  const names = Object.keys(files);

  for (const f of ['README.txt', '3-settings.txt', '4-how-signing-works.txt', '5-questions.txt']) expect(names).toContain(f);
  // Exactly the company's own current documents: one PDF per T&Cs, a template and a sample per contract.
  expect(names.filter((n) => n.startsWith('1-terms/') && n.endsWith('.pdf'))).toHaveLength(ownTerms);
  expect(names.filter((n) => n.startsWith('2-contracts/') && n.endsWith('-template.txt'))).toHaveLength(ownContracts);
  const samples = names.filter((n) => n.startsWith('2-contracts/') && n.endsWith('-sample.pdf'));
  expect(samples).toHaveLength(ownContracts);
  for (const n of samples) expect(strFromU8(files[n].slice(0, 5))).toBe('%PDF-');

  expect(strFromU8(files['README.txt'])).toContain(`Review pack for ${companyName}`);
  const settings = strFromU8(files['3-settings.txt']);
  const s = (await db.from('company_settings').select('driver_min_age').eq('id', DEMO_COMPANY_ID).single()).data!;
  expect(settings).toContain(`Minimum driver age: ${s.driver_min_age ?? 'not set'}`);
  expect(strFromU8(files['4-how-signing-works.txt'])).toContain('SHA-256');
});

test('signed-out callers are refused, and a bad language is rejected', async ({ playwright, baseURL, page }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get('/api/staff/legal/review-pack?locale=en')).status()).toBe(401);
  await ctx.dispose();
  await page.goto(`/${LOCALE}/staff/settings/terms`);
  expect((await page.request.get('/api/staff/legal/review-pack?locale=xx')).status()).toBe(400);
});

// Needs the non-manager demo login (Alpine Demo B only). Signs in like the app does (cookie
// session) and calls the route with those cookies.
test('staff who are not managers cannot download the pack', async ({ playwright, baseURL }) => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  const jar = new Map<string, string>();
  const supabase = createServerClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (cookies) => { for (const { name, value } of cookies) { if (value) jar.set(name, value); else jar.delete(name); } },
    },
  });
  const { data: auth, error } = await supabase.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  const { data: p } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
  expect([ALPINE_DEMO_ID, DEMO_COMPANY_ID], 'the non-manager login must be in a demo company').toContain(p!.company_id);
  expect(p!.role === 'admin' || p!.can_manage, 'the login must not be a manager').toBe(false);

  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: {
      ...(bypass ? { 'x-vercel-protection-bypass': bypass } : {}),
      cookie: [...jar].map(([n, v]) => `${n}=${v}`).join('; '),
    },
  });
  try {
    expect((await ctx.get('/api/staff/legal/review-pack?locale=en')).status()).toBe(403);
    expect((await ctx.get('/api/staff/legal/review-pack?locale=en&format=email')).status()).toBe(403);
  } finally {
    await ctx.dispose();
    await supabase.auth.signOut({ scope: 'local' });
  }
});

// "My lawyer has checked these documents" (migration 132). Records are append-only, so each run
// adds one row to the demo company's history (demo data only).
test('a manager records the lawyer check; the card shows it, and the record names the current documents', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  await page.goto(`/${LOCALE}/staff/settings/terms#lawyer`);
  const box = page.getByTestId('lawyer-check');
  await expect(box).toBeVisible({ timeout: 60_000 });
  const firm = `E2E Law ${Date.now()}`;
  await box.getByTestId('lawyer-check-tick').check();
  await box.getByTestId('lawyer-check-reviewer').fill(firm);
  await box.getByTestId('lawyer-check-date').fill('2026-11-30');
  await box.getByTestId('lawyer-check-save').click();
  await expect(box.getByTestId('lawyer-check-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(box).toHaveAttribute('data-recorded', 'true');
  await expect(box).toHaveAttribute('data-changed', 'false');
  await expect(box.getByTestId('lawyer-check-current')).toContainText(firm);

  const { data } = await db.from('legal_reviews').select('reviewed_on, reviewer, documents, confirmed_by')
    .eq('company_id', DEMO_COMPANY_ID).eq('reviewer', firm).single();
  expect(data!.reviewed_on).toBe('2026-11-30');
  expect(data!.confirmed_by).toBe(userId);
  const { data: docs } = await db.from('legal_documents').select('id').eq('company_id', DEMO_COMPANY_ID).is('retired_at', null);
  expect((data!.documents as { id: string }[]).map((d) => d.id).sort()).toEqual((docs ?? []).map((d) => d.id as string).sort());
});

test('the server fills in who, when and which documents; rows cannot be changed or deleted', async () => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  // Client-sent documents and confirmed_by are ignored.
  const { data: row, error } = await db.from('legal_reviews').insert({
    company_id: DEMO_COMPANY_ID, reviewed_on: '2026-11-29', reviewer: 'E2E trigger check',
    documents: [{ id: '00000000-0000-0000-0000-000000000000' }], confirmed_by: '00000000-0000-0000-0000-000000000000',
  }).select('id, documents, confirmed_by').single();
  expect(error).toBeNull();
  expect(row!.confirmed_by).toBe(userId);
  expect((row!.documents as { id: string }[]).some((d) => d.id === '00000000-0000-0000-0000-000000000000')).toBe(false);
  expect((row!.documents as unknown[]).length).toBe(ownTerms + ownContracts);

  // No updates or deletes, not even by a manager of the same company.
  const upd = await db.from('legal_reviews').update({ reviewer: 'changed' }).eq('id', row!.id).select('id');
  expect(upd.error !== null || (upd.data ?? []).length === 0).toBe(true);
  const del = await db.from('legal_reviews').delete().eq('id', row!.id).select('id');
  expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);
  const still = await db.from('legal_reviews').select('reviewer').eq('id', row!.id).single();
  expect(still.data!.reviewer).toBe('E2E trigger check');

  // A date in the future is refused.
  const future = await db.from('legal_reviews').insert({ company_id: DEMO_COMPANY_ID, reviewed_on: '2099-01-01' });
  expect(future.error).not.toBeNull();
});

// Migration 133: each check also records the settings the lawyer saw (never taken from the client),
// and the card names a setting changed after the check. Changes the demo company's VAT ID for a
// moment and puts it back.
test('the record keeps the current settings; a setting changed later is named on the card', async ({ page }) => {
  test.skip(ownTerms + ownContracts === 0, 'demo company has no published documents');
  const { data: co } = await db.from('companies').select('vat_id').eq('id', DEMO_COMPANY_ID).single();
  const { data: cs } = await db.from('company_settings').select('driver_max_age').eq('id', DEMO_COMPANY_ID).single();
  const { data: row, error } = await db.from('legal_reviews').insert({
    company_id: DEMO_COMPANY_ID, reviewed_on: '2026-11-30', reviewer: 'E2E settings check',
    settings: { driver_max_age: 999 },
  }).select('settings').single();
  expect(error).toBeNull();
  const snap = row!.settings as Record<string, unknown>;
  expect(snap.vat_id ?? null).toBe(co!.vat_id ?? null);
  expect(snap.driver_max_age ?? null).toBe(cs!.driver_max_age ?? null);

  await page.goto(`/${LOCALE}/staff/settings/terms#lawyer`);
  const box = page.getByTestId('lawyer-check');
  await expect(box).toHaveAttribute('data-recorded', 'true', { timeout: 60_000 });
  await expect(box).toHaveAttribute('data-settings-changed', 'false');

  const original = co!.vat_id as string | null;
  try {
    const upd = await db.from('companies').update({ vat_id: `E2E${Date.now()}` }).eq('id', DEMO_COMPANY_ID).select('id');
    expect((upd.data ?? []).length).toBe(1);
    await page.reload();
    await expect(box).toHaveAttribute('data-settings-changed', 'true', { timeout: 60_000 });
    await expect(box.getByTestId('lawyer-check-settings-changed')).toContainText('VAT ID');
  } finally {
    await db.from('companies').update({ vat_id: original }).eq('id', DEMO_COMPANY_ID);
  }
});

test('no access to another company’s records, and none for signed-out visitors', async () => {
  const other = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID; // the other demo company
  const ins = await db.from('legal_reviews').insert({ company_id: other, reviewed_on: '2026-11-30', reviewer: 'E2E cross-company' });
  expect(ins.error).not.toBeNull();
  const read = await db.from('legal_reviews').select('id').eq('company_id', other);
  expect(read.data ?? []).toHaveLength(0);

  const anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), { auth: { persistSession: false } });
  const anonRead = await anon.from('legal_reviews').select('id').limit(1);
  expect(anonRead.error !== null || (anonRead.data ?? []).length === 0).toBe(true);
  const anonIns = await anon.from('legal_reviews').insert({ company_id: DEMO_COMPANY_ID, reviewed_on: '2026-11-30' });
  expect(anonIns.error).not.toBeNull();
});

// Needs the non-manager demo login (Alpine Demo B only).
test('staff who are not managers can see the record but not add one', async () => {
  const email = process.env.E2E_NONMANAGER_EMAIL;
  const password = process.env.E2E_NONMANAGER_PASSWORD;
  test.skip(!email || !password, 'no non-manager e2e login configured');
  const client = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: auth, error } = await client.auth.signInWithPassword({ email: email!, password: password! });
  expect(error).toBeNull();
  try {
    const { data: p } = await client.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', auth.user!.id).single();
    expect([ALPINE_DEMO_ID, ALPINE_B_DEMO_ID]).toContain(p!.company_id);
    expect(p!.role === 'admin' || p!.can_manage).toBe(false);
    const ins = await client.from('legal_reviews').insert({ company_id: p!.company_id, reviewed_on: '2026-11-30', reviewer: 'E2E staff' });
    expect(ins.error).not.toBeNull();
    expect((await client.from('legal_reviews').select('id').eq('company_id', p!.company_id)).error).toBeNull();
  } finally {
    await client.auth.signOut({ scope: 'local' });
  }
});
