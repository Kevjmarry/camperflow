import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { unzipSync, strFromU8 } from 'fflate';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { companyStatusFromStripe, lifecycleUpdate, cleanupDecision, addMonths, type CleanupCompany } from '../../../lib/accounts/lifecycle';
import { buildCompanyExport, listCompanyExportFiles, ownRowsOnly } from '../../../lib/accounts/exportData';

// Account data lifecycle (migration 165; Terms "Data processing agreement", "Ending the service").
// 1. The nightly cleanup rules: who is deleted or warned and when, who is always skipped.
// 2. Stripe status mapping and when cancelled_at is set or cleared.
// 3. Nobody but the server can delete a company, set the lifecycle dates or read the log.
// 4. "Export my data": the ZIP holds only the demo company's own rows and files.
// Alpine demo companies only; nothing is changed.

const LOCALE = 'en';
const OTHER = '11111111-1111-4111-8111-111111111111';
const now = new Date('2027-06-01T03:00:00Z');
const base: CleanupCompany = {
  id: OTHER, billing_exempt: false, demo_frozen_date: null, subscription_status: 'none',
  cancelled_at: null, trial_ends_at: null, deletion_warning_sent_at: null,
};
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString();

let db: SupabaseClient;
let anon: SupabaseClient;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test('always skipped: billing-exempt, demo and paying companies, whatever their dates', () => {
  const old = { cancelled_at: daysAgo(400), trial_ends_at: daysAgo(800), deletion_warning_sent_at: daysAgo(300) };
  expect(cleanupDecision({ ...base, ...old, subscription_status: 'cancelled', billing_exempt: true }, now)).toEqual({ action: 'skip', reason: 'exempt' });
  expect(cleanupDecision({ ...base, ...old, subscription_status: 'cancelled', demo_frozen_date: '2026-05-31' }, now)).toEqual({ action: 'skip', reason: 'demo' });
  for (const id of ['aa8c5a35-8c06-4dee-8c13-7b3523f549d2', 'e2eb0000-0000-4000-8000-00000000000b']) {
    expect(cleanupDecision({ ...base, ...old, id, subscription_status: 'cancelled' }, now)).toEqual({ action: 'skip', reason: 'demo' });
  }
  for (const s of ['active', 'trialing', 'past_due']) {
    expect(cleanupDecision({ ...base, ...old, subscription_status: s }, now), s).toEqual({ action: 'skip', reason: 'paying' });
  }
});

test('cancelled companies: kept 90 days after cancelled_at, then deleted; no date = never', () => {
  const c = { ...base, subscription_status: 'cancelled' };
  expect(cleanupDecision({ ...c, cancelled_at: null }, now)).toEqual({ action: 'skip', reason: 'cancelled_no_date' });
  const d89 = cleanupDecision({ ...c, cancelled_at: daysAgo(89) }, now);
  expect(d89.action).toBe('wait');
  expect(d89).toMatchObject({ reason: 'cancelled_keep', deleteOn: new Date(now.getTime() + 86_400_000).toISOString() });
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(90) }, now)).toEqual({ action: 'delete', reason: 'cancelled_90_days' });
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(200) }, now)).toEqual({ action: 'delete', reason: 'cancelled_90_days' });
  // Still in its trial or grace week (trial extended after cancelling): never touched.
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(200), trial_ends_at: daysAgo(-5) }, now)).toEqual({ action: 'skip', reason: 'in_trial' });
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(200), trial_ends_at: daysAgo(6) }, now)).toEqual({ action: 'skip', reason: 'in_trial' });
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(200), trial_ends_at: daysAgo(7) }, now)).toEqual({ action: 'delete', reason: 'cancelled_90_days' });
  // A cancelled company is never sent the trial warning, however old its trial is.
  expect(cleanupDecision({ ...c, cancelled_at: daysAgo(10), trial_ends_at: daysAgo(800) }, now).action).toBe('wait');
});

test('trial ended, no plan: warned 30 days before 12 months, deleted at 12 months, never sooner than 30 days after the warning', () => {
  const trialEnd = '2026-06-01T03:00:00Z'; // 12 months before `now`
  const deleteAt = addMonths(trialEnd, 12);
  expect(deleteAt.toISOString()).toBe('2027-06-01T03:00:00.000Z');
  expect(addMonths('2026-01-31T00:00:00Z', 1).toISOString()).toBe('2026-03-03T00:00:00.000Z');
  const warnAt = new Date(deleteAt.getTime() - 30 * 86_400_000);
  const c = { ...base, trial_ends_at: trialEnd };

  expect(cleanupDecision({ ...c, trial_ends_at: null }, now)).toEqual({ action: 'skip', reason: 'no_trial_date' });
  expect(cleanupDecision(c, new Date(warnAt.getTime() - 1000))).toEqual({ action: 'skip', reason: 'not_due' });
  expect(cleanupDecision(c, warnAt)).toEqual({ action: 'warn', reason: 'trial_ended', deleteOn: deleteAt.toISOString() });
  // Not warned yet at 12 months (e.g. the email failed): warn first, never delete.
  expect(cleanupDecision(c, new Date('2028-01-01T00:00:00Z')).action).toBe('warn');

  // Warned on time: deleted at 12 months.
  const warned = { ...c, deletion_warning_sent_at: warnAt.toISOString() };
  expect(cleanupDecision(warned, new Date(deleteAt.getTime() - 1000))).toMatchObject({ action: 'wait', reason: 'warned_recently', deleteOn: deleteAt.toISOString() });
  expect(cleanupDecision(warned, deleteAt)).toEqual({ action: 'delete', reason: 'trial_ended_12_months' });

  // Warned late (5 days before): deleted 30 days after the warning, not at 12 months.
  const late = new Date(deleteAt.getTime() - 5 * 86_400_000);
  const lateWarned = { ...c, deletion_warning_sent_at: late.toISOString() };
  const earliest = new Date(late.getTime() + 30 * 86_400_000);
  expect(cleanupDecision(lateWarned, deleteAt)).toMatchObject({ action: 'wait', deleteOn: earliest.toISOString() });
  expect(cleanupDecision(lateWarned, earliest)).toEqual({ action: 'delete', reason: 'trial_ended_12_months' });

  // Still in the trial or recently ended: nothing.
  expect(cleanupDecision({ ...base, trial_ends_at: daysAgo(-10) }, now).action).toBe('skip');
  expect(cleanupDecision({ ...base, trial_ends_at: daysAgo(30) }, now).action).toBe('skip');
});

test('Stripe status → company status; cancelled_at set once, cleared when paying again', () => {
  const map: [string, boolean, string][] = [
    ['active', false, 'active'], ['trialing', false, 'trialing'], ['past_due', false, 'past_due'],
    ['unpaid', false, 'cancelled'], ['canceled', false, 'cancelled'], ['incomplete_expired', false, 'cancelled'],
    ['incomplete', false, 'none'], ['paused', false, 'none'], ['active', true, 'none'], ['something_new', false, 'none'],
  ];
  for (const [s, paused, want] of map) expect(companyStatusFromStripe(s, paused), `${s} ${paused}`).toBe(want);

  const t = new Date('2027-01-02T10:00:00Z');
  expect(lifecycleUpdate('cancelled', { cancelled_at: null }, t)).toEqual({ cancelled_at: t.toISOString() });
  expect(lifecycleUpdate('cancelled', { cancelled_at: '2026-12-01T00:00:00Z' }, t)).toEqual({});
  for (const s of ['active', 'trialing', 'past_due'] as const) {
    expect(lifecycleUpdate(s, { cancelled_at: '2026-12-01T00:00:00Z' }, t)).toEqual({ cancelled_at: null, deletion_warning_sent_at: null });
  }
  expect(lifecycleUpdate('none', { cancelled_at: '2026-12-01T00:00:00Z' }, t)).toEqual({});
});

test('only the server can delete a company, set the lifecycle dates or read the deletion log', async () => {
  for (const [who, client] of [['anon', anon], ['staff', db]] as const) {
    const del = await client.rpc('delete_company_data', { p_company_id: DEMO_COMPANY_ID });
    expect(del.error, `${who} delete_company_data`).not.toBeNull();
    const log = await client.from('company_deletion_log').select('id').limit(1);
    expect(log.error, `${who} reads the log`).not.toBeNull();
  }
  // The export's file list (166): never for anonymous visitors.
  expect((await anon.rpc('export_company_files')).error, 'anon export_company_files').not.toBeNull();
  for (const col of ['cancelled_at', 'deletion_warning_sent_at']) {
    const res = await db.from('companies').update({ [col]: '2020-01-01T00:00:00Z' }).eq('id', DEMO_COMPANY_ID).select('id');
    expect(res.error, `staff sets ${col}`).not.toBeNull();
  }
  const { data } = await db.from('companies').select('cancelled_at, deletion_warning_sent_at').eq('id', DEMO_COMPANY_ID).single();
  expect(data?.cancelled_at ?? null).toBeNull();
});

test('227: standard (system) checklists still can\'t be deleted or renamed by staff, even with the delete marker set', async () => {
  const { data: tpl } = await db.from('checklist_templates').select('id, name')
    .eq('company_id', DEMO_COMPANY_ID).eq('is_system', true).limit(1).maybeSingle();
  test.skip(!tpl, 'the demo company has no system checklist template');
  // Delete: refused (guard trigger or RLS); the template is still there.
  await db.from('checklist_templates').delete().eq('id', tpl!.id);
  // Rename: refused or ignored; the name stays.
  await db.from('checklist_templates').update({ name: `${tpl!.name} (renamed by e2e)` }).eq('id', tpl!.id);
  const { data: after } = await db.from('checklist_templates').select('id, name').eq('id', tpl!.id).single();
  expect(after).toEqual({ id: tpl!.id, name: tpl!.name });
  // The marker only lives inside delete_company_data()'s own transaction; a client can't set it
  // through the API (set_config is not exposed), so the call fails.
  expect((await db.rpc('set_config', { setting_name: 'camperflow.deleting_company', new_value: DEMO_COMPANY_ID, is_local: false })).error).not.toBeNull();
});

test('the nightly cleanup job refuses callers without the cron secret', async ({ playwright, baseURL }) => {
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await playwright.request.newContext({
    baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {},
  });
  expect((await ctx.get('/api/cron/account-cleanup')).status()).toBe(401);
  expect((await ctx.get('/api/cron/account-cleanup', { headers: { authorization: 'Bearer wrong' } })).status()).toBe(401);
  await ctx.dispose();
});

test('export: rows of another company are refused', () => {
  const r = ownRowsOnly([{ id: 1, company_id: DEMO_COMPANY_ID }, { id: 2, company_id: OTHER }], DEMO_COMPANY_ID);
  expect(r.rows.map((x) => x.id)).toEqual([1]);
  expect(r.dropped).toBe(1);
});

test('export button: shown to company admins only', async ({ page }) => {
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  const isAdmin = me?.role === 'admin';
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#data-export`);
  await expect(page.getByTestId('company-tab-company')).toBeVisible({ timeout: 60_000 });
  if (isAdmin) {
    await expect(page.getByTestId('company-tab-advanced')).toHaveAttribute('aria-selected', 'true', { timeout: 30_000 });
    await expect(page.getByTestId('data-export-start')).toBeVisible();
  } else {
    await expect(page.getByTestId('company-tab-advanced')).toHaveCount(0);
    await expect(page.getByTestId('data-export')).toHaveCount(0);
  }
});

test("export ZIP: only the demo company's own rows and files", async ({}, testInfo) => {
  // Records in the ZIP plus the list of files it would download (export_company_files, 166; the
  // photos themselves are not downloaded here: the demo has hundreds). Mobile projects only.
  test.skip(testInfo.project.name === 'desktop-chromium', 'runs on the mobile projects only');
  test.setTimeout(120_000);
  const blob = await buildCompanyExport(db, DEMO_COMPANY_ID, undefined, { includeFiles: false });
  const files = unzipSync(new Uint8Array(await blob.arrayBuffer()));
  const names = Object.keys(files);
  expect(names).toContain('README.txt');
  expect(names).toContain('records/companies.json');
  expect(names.filter((n) => n.startsWith('files/'))).toEqual([]);

  const companies = JSON.parse(strFromU8(files['records/companies.json'])) as { id: string }[];
  expect(companies.map((c) => c.id)).toEqual([DEMO_COMPANY_ID]);
  const settings = JSON.parse(strFromU8(files['records/company_settings.json'])) as { id: string }[];
  expect(settings.map((c) => c.id)).toEqual([DEMO_COMPANY_ID]);

  let rows = 0;
  for (const name of names.filter((n) => n.startsWith('records/'))) {
    const list = JSON.parse(strFromU8(files[name])) as Record<string, unknown>[];
    for (const r of list) {
      if ('company_id' in r) { expect(r.company_id, name).toBe(DEMO_COMPANY_ID); rows++; }
    }
  }
  expect(rows).toBeGreaterThan(0);
  expect(strFromU8(files['README.txt'])).not.toMatch(/of another company were refused|outside the company's folders/);
  // Every table was readable (a wrong link column or a missing grant shows up as "not included").
  expect(strFromU8(files['README.txt'])).not.toMatch(/: not included/);

  // Files: only under the company's folder, or under one of its own vehicles' folders.
  const { data: vehicles } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID);
  const vehicleIds = (vehicles ?? []).map((v) => v.id as string);
  const listed = await listCompanyExportFiles(db, DEMO_COMPANY_ID, vehicleIds);
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role').eq('auth_user_id', user!.id).single();
  if (me?.role !== 'admin') {
    // Not an admin: no file list at all.
    expect(listed.files).toEqual([]);
    expect(listed.notes.join(' ')).toMatch(/forbidden/);
    return;
  }
  expect(listed.files.length).toBeGreaterThan(0);
  for (const [bucket, path] of listed.files) {
    const top = path.split('/')[0];
    if (bucket === 'vehicle-photos') expect(vehicleIds, path).toContain(top);
    else expect(top, `${bucket}/${path}`).toBe(DEMO_COMPANY_ID);
  }
  expect(listed.notes.filter((n) => n.includes('outside'))).toEqual([]);
});
