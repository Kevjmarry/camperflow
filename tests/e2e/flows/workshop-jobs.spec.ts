import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { hasNonManager, nonManagerPage } from '../fixtures/non-manager';

// Migration 252 (Kevin 2027-01-02): workshop jobs. Mechanical work on own vans and customers' vans,
// on the Problems page: what job, what vehicle, when, who. Off until a manager switches it on.
// Demo companies only. Every job made here is deleted and the company switch is put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = Date.now().toString(36);
const TITLE = `E2E workshop ${RUN}`;
let db: SupabaseClient;
let manager = false;
let ready = false;
let switchWas: boolean | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).eq('company_id', DEMO_COMPANY_ID).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  // Before migration 252 is applied there is no table: the tests skip.
  const probe = await db.from('workshop_jobs').select('id').eq('company_id', DEMO_COMPANY_ID).limit(1);
  ready = !probe.error;
  if (!ready || !manager) return;
  const { data: s } = await db.from('company_settings').select('workshop_jobs_enabled').eq('id', DEMO_COMPANY_ID).single();
  switchWas = s!.workshop_jobs_enabled === true;
});

test.afterAll(async () => {
  if (!db || !ready || !manager) return;
  // Jobs are deleted while the switch is on (the rows are out of reach when it is off).
  await db.from('company_settings').update({ workshop_jobs_enabled: true }).eq('id', DEMO_COMPANY_ID);
  await db.from('workshop_jobs').delete().eq('company_id', DEMO_COMPANY_ID).like('title', 'E2E workshop %');
  if (switchWas !== null) await db.from('company_settings').update({ workshop_jobs_enabled: switchWas }).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('off: a manager sees only the switch; switching it on shows the list', async ({ page }) => {
  test.skip(!ready, 'migration 252 is not applied yet');
  test.skip(!manager, 'managers only');
  expect((await db.from('company_settings').update({ workshop_jobs_enabled: false }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  // Off in the database too: the rows are out of reach and nothing can be added.
  const blocked = await db.from('workshop_jobs').insert({ company_id: DEMO_COMPANY_ID, title: `${TITLE} blocked`, customer_vehicle: 'Test van' }).select('id');
  expect(blocked.error, 'adding a job while the switch is off').not.toBeNull();

  await page.goto(`/${LOCALE}/staff/problems`);
  const box = page.getByTestId('workshop-jobs');
  await expect(box).toHaveAttribute('data-on', 'false', { timeout: 60_000 });
  await expect(box.getByTestId('workshop-add')).toHaveCount(0);
  // click, not check(): the tick shows only after the database has saved it.
  await box.getByTestId('workshop-switch').click();
  await expect(box).toHaveAttribute('data-on', 'true', { timeout: 30_000 });
  await expect(box.getByTestId('workshop-switch')).toBeChecked();
  await expect(box.getByTestId('workshop-add')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await db.from('company_settings').select('workshop_jobs_enabled').eq('id', DEMO_COMPANY_ID).single()).data?.workshop_jobs_enabled).toBe(true);
});

test('a job on a customer\'s vehicle: add it, take it with a time, mark it done, put it back, remove it', async ({ page }) => {
  test.skip(!ready, 'migration 252 is not applied yet');
  test.skip(!manager, 'managers only');
  expect((await db.from('company_settings').update({ workshop_jobs_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/problems`);
  const box = page.getByTestId('workshop-jobs');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(box).toHaveAttribute('data-on', 'true');

  // Add: the job and the vehicle are needed; the customer details are free text.
  await expect(async () => {
    if (!(await box.getByTestId('workshop-form').count())) await box.getByTestId('workshop-add').click({ timeout: 5_000 });
    await expect(box.getByTestId('workshop-form')).toBeVisible({ timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  await box.getByTestId('workshop-title').fill(TITLE);
  await expect(box.getByTestId('workshop-save')).toBeDisabled();
  await box.getByTestId('workshop-customer').check();
  await box.getByTestId('workshop-customer-vehicle').fill('VW California');
  await box.getByTestId('workshop-customer-plate').fill('E2E 123');
  await box.getByTestId('workshop-customer-name').fill('E2E Customer');
  await box.getByTestId('workshop-customer-phone').fill('+421 900 000 000');
  await box.getByTestId('workshop-save').click();

  const row = box.locator('[data-testid="workshop-row"]').filter({ hasText: TITLE });
  await expect(row).toHaveCount(1, { timeout: 30_000 });
  await expect(row.getByTestId('workshop-row-vehicle')).toContainText('VW California · E2E 123');
  await expect(row.getByTestId('workshop-row-customer')).toContainText('E2E Customer');
  await expect(row.getByTestId('workshop-row-who')).toContainText('Nobody on it yet');
  await expect(row).toHaveAttribute('data-mine', 'false');

  // Take it with a time.
  const d = new Date(Date.now() + 3 * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, '0');
  const when = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:30`;
  await row.getByTestId('workshop-row-when').fill(when);
  await row.getByTestId('workshop-take').click();
  await expect(row).toHaveAttribute('data-mine', 'true', { timeout: 30_000 });
  await expect(row.getByTestId('workshop-row-who')).toContainText('Me');
  const { data: saved } = await db.from('workshop_jobs').select('id, assigned_profile_id, planned_at, created_by, done').eq('company_id', DEMO_COMPANY_ID).eq('title', TITLE).single();
  expect(saved!.assigned_profile_id).toBeTruthy();
  expect(saved!.created_by, 'the database stamps who added it').toBe(saved!.assigned_profile_id);
  expect(saved!.planned_at).toBeTruthy();

  // Nothing spills sideways on a phone.
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

  // Done, then back again.
  await row.getByTestId('workshop-done').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  const lately = box.getByTestId('workshop-done-lately');
  await lately.locator('summary').click();
  const doneRow = lately.locator('[data-testid="workshop-done-row"]').filter({ hasText: TITLE });
  await expect(doneRow).toHaveCount(1);
  const { data: fin } = await db.from('workshop_jobs').select('done_at, done_by').eq('id', saved!.id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(fin!.done_at).toBeTruthy();
  expect(fin!.done_by).toBe(saved!.assigned_profile_id);
  await doneRow.getByTestId('workshop-reopen').click();
  await expect(row).toHaveCount(1, { timeout: 30_000 });

  // Remove asks once.
  await row.getByTestId('workshop-remove').click();
  await row.getByTestId('workshop-remove-no').click();
  await expect(row).toHaveCount(1);
  await row.getByTestId('workshop-remove').click();
  await row.getByTestId('workshop-remove-yes').click();
  await expect(row).toHaveCount(0, { timeout: 30_000 });
  expect((await db.from('workshop_jobs').select('id').eq('id', saved!.id).eq('company_id', DEMO_COMPANY_ID)).data).toHaveLength(0);
});

test('the database: a job needs a vehicle, and goes only to a mechanic or manager of the company', async () => {
  test.skip(!ready, 'migration 252 is not applied yet');
  test.skip(!manager, 'managers only');
  expect((await db.from('company_settings').update({ workshop_jobs_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const noVehicle = await db.from('workshop_jobs').insert({ company_id: DEMO_COMPANY_ID, title: `${TITLE} no vehicle` }).select('id');
  expect(noVehicle.error?.code ?? 'no error').toBe('23514');
  const stranger = await db.from('workshop_jobs').insert({ company_id: DEMO_COMPANY_ID, title: `${TITLE} stranger`, customer_vehicle: 'Test van', assigned_profile_id: '00000000-0000-4000-8000-0000000000aa' }).select('id');
  expect(stranger.error, 'a person outside the company').not.toBeNull();
  // The vehicle cannot be taken off a job afterwards.
  const { data: van } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').limit(1);
  if (van?.length) {
    const own = await db.from('workshop_jobs').insert({ company_id: DEMO_COMPANY_ID, title: `${TITLE} own van`, vehicle_id: van[0].id }).select('id').single();
    expect(own.error).toBeNull();
    const strip = await db.from('workshop_jobs').update({ vehicle_id: null }).eq('id', own.data!.id).eq('company_id', DEMO_COMPANY_ID).select('id');
    expect(strip.error?.code ?? 'no error', 'taking the vehicle off a job').toBe('23514');
    const finish = await db.from('workshop_jobs').update({ done: true }).eq('id', own.data!.id).eq('company_id', DEMO_COMPANY_ID).select('done_at');
    expect(finish.error).toBeNull();
    expect(finish.data?.[0]?.done_at).toBeTruthy();
  }
  const { data: cleaner } = await db.from('staff_profiles').select('profile_id').eq('company_id', DEMO_COMPANY_ID).eq('active', true)
    .eq('role', 'staff').eq('can_manage', false).eq('can_mechanical', false).limit(1);
  if (cleaner?.length) {
    const toCleaner = await db.from('workshop_jobs').insert({ company_id: DEMO_COMPANY_ID, title: `${TITLE} cleaner`, customer_vehicle: 'Test van', assigned_profile_id: cleaner[0].profile_id }).select('id');
    expect(toCleaner.error?.code ?? 'no error', 'a job cannot go to someone who is not a mechanic').toBe('23514');
  }
});

// Needs the non-manager login (Alpine Demo B, the WebKit run): plain staff without the Mechanical tick see nothing.
test('staff who are not mechanics see no workshop jobs', async ({ browser, baseURL }, testInfo) => {
  test.skip(!ready, 'migration 252 is not applied yet');
  test.skip(!manager || !hasNonManager(), 'no non-manager e2e login (Alpine Demo B run only)');
  expect((await db.from('company_settings').update({ workshop_jobs_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const { ctx, page } = await nonManagerPage(browser, baseURL!, testInfo.project.use.viewport ?? null);
  try {
    await page.goto(`/${LOCALE}/staff/problems`);
    await expect(page.getByTestId('problems-page')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
    // The borrowed login may or may not have the Mechanical tick: the list follows it exactly.
    const { data: nm } = await db.from('staff_profiles').select('can_mechanical, email').eq('company_id', DEMO_COMPANY_ID).eq('email', process.env.E2E_NONMANAGER_EMAIL!).maybeSingle();
    if (nm) {
      if (nm.can_mechanical) await expect(page.getByTestId('workshop-jobs')).toBeVisible({ timeout: 30_000 });
      else { await page.waitForTimeout(3_000); await expect(page.getByTestId('workshop-jobs')).toHaveCount(0); }
    }
  } finally { await ctx.close(); }
});
