import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Setup guide (migration 154): steps one by one, "Skip, I'll come back to it" moves a step to
// "Come back to these", hand-ticked steps can be marked done and undone, and a company that has
// never seen the guide is sent there once from Operations. Progress lives in
// company_settings.setup_state of the demo company; the original value is put back afterwards.

const LOCALE = 'en';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let original: unknown = null;

type State = { seen?: boolean; skipped?: string[]; done?: string[] };

async function readState(): Promise<State> {
  const { data, error } = await db.from('company_settings').select('setup_state').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  return (data?.setup_state ?? {}) as State;
}

async function writeState(s: State) {
  const { error } = await db.from('company_settings').update({ setup_state: s }).eq('id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
}

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  original = await readState();
});

test.afterAll(async () => {
  if (original) await db.from('company_settings').update({ setup_state: original }).eq('id', DEMO_COMPANY_ID);
});

test('the guide lists the steps with required/optional badges and working links', async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  const guide = page.getByTestId('setup-guide');
  await expect(guide).toBeVisible({ timeout: 60_000 });

  const progress = page.getByTestId('guide-progress');
  const total = Number(await progress.getAttribute('data-total'));
  expect(total).toBeGreaterThanOrEqual(4); // company, vehicles, guest, team at least

  // "Check the checklists" can't be detected, so it starts open in the list.
  const step = page.getByTestId('guide-step-checklists');
  await expect(step).toBeVisible();
  await expect(page.getByTestId('guide-badge-checklists')).toHaveText('Optional');
  // Links carry the step, so the page opened shows "Setup step X of N" (Epic setup PR 2).
  await expect(page.getByTestId('guide-open-checklists')).toHaveAttribute('href',
    new RegExp(`^/${LOCALE}/staff/checklists/templates\\?setup=checklists&step=\\d+&of=\\d+$`)); // of = all steps (data-total counts required ones)
  await expect(page.getByTestId('guide-done-checklists')).toBeVisible();
  await expect(page.getByTestId('guide-skip-checklists')).toBeVisible();
});

test("skip moves a step to 'Come back to these', and back to the list again", async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('guide-step-checklists')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('guide-skip-checklists').click();
  await expect(page.getByTestId('guide-later-checklists')).toBeVisible();
  await expect(page.getByTestId('guide-step-checklists')).toHaveCount(0);
  await expect.poll(async () => (await readState()).skipped ?? [], { timeout: 20_000 }).toContain('checklists'); // saved in the background

  // Still there after a reload: the list of skipped steps is saved for the company.
  await page.reload();
  await expect(page.getByTestId('guide-later-checklists')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('guide-unskip-checklists').click();
  await expect(page.getByTestId('guide-step-checklists')).toBeVisible();
  await expect(page.getByTestId('guide-later')).toHaveCount(0);
  await expect.poll(async () => (await readState()).skipped ?? []).not.toContain('checklists');
});

test('a hand-ticked step can be marked done and undone', async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('guide-step-checklists')).toBeVisible({ timeout: 60_000 });

  await page.getByTestId('guide-done-checklists').click();
  await expect(page.getByTestId('guide-step-checklists')).toHaveCount(0);
  await expect.poll(async () => (await readState()).done ?? []).toContain('checklists');

  const doneList = page.getByTestId('guide-done-list');
  await doneList.locator('summary').click();
  await expect(page.getByTestId('guide-done-item-checklists')).toBeVisible();
  await page.getByTestId('guide-undo-checklists').click();
  await expect(page.getByTestId('guide-step-checklists')).toBeVisible();
  await expect.poll(async () => (await readState()).done ?? []).not.toContain('checklists');
});

test('when everything else is done, the skipped steps are shown at the top', async ({ page }) => {
  // Skip every step that is still open: the list is empty, so "Nearly there" and the skipped steps lead.
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('setup-guide')).toBeVisible({ timeout: 60_000 });
  const open = await page.locator('[data-testid^="guide-step-"]').evaluateAll((els) =>
    els.map((e) => (e.getAttribute('data-testid') ?? '').replace('guide-step-', '')));
  expect(open).toContain('checklists');
  await writeState({ seen: true, skipped: open, done: [] });

  await page.reload();
  await expect(page.getByTestId('guide-nearly')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide-todo')).toHaveCount(0);
  for (const k of open) await expect(page.getByTestId(`guide-later-${k}`)).toBeVisible();
});

test('a company that has never seen the guide is sent there once from Operations', async ({ page }) => {
  await writeState({ seen: false, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/setup$`), { timeout: 60_000 });
  await expect(page.getByTestId('setup-guide')).toBeVisible();
  await expect.poll(async () => (await readState()).seen).toBe(true);

  // Seen now: Operations opens normally.
  await page.goto(`/${LOCALE}/staff/operations`);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/operations`));
});

test('documents come first and are optional; T&Cs are optional too', async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('setup-guide')).toBeVisible({ timeout: 60_000 });
  // "documents" is the first step, open or done.
  const first = await page.locator('[data-testid^="guide-step-"], [data-testid^="guide-done-item-"]').evaluateAll((els) =>
    els.map((e) => (e.getAttribute('data-testid') ?? '').replace(/^guide-(step|done-item)-/, '')));
  expect(first).toContain('documents');
  const steps = page.locator('[data-testid^="guide-step-"]');
  if (await page.getByTestId('guide-step-documents').count()) {
    await expect(steps.first()).toHaveAttribute('data-testid', 'guide-step-documents');
    await expect(page.getByTestId('guide-badge-documents')).toHaveText('Optional');
    await expect(page.getByTestId('guide-open-documents')).toHaveAttribute('href', new RegExp(`/staff/settings/terms\\?setup=documents&step=1&of=\\d+#documents$`));
  }
  if (await page.getByTestId('guide-badge-terms').count()) await expect(page.getByTestId('guide-badge-terms')).toHaveText('Optional');
});

test('a page opened from the guide says which step it is and links back', async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/checklists/templates?setup=checklists&step=7&of=12`);
  const banner = page.getByTestId('setup-step-banner');
  await expect(banner).toBeVisible({ timeout: 60_000 });
  await expect(banner).toContainText('Setup step 7 of 12');
  await expect(banner).toContainText('Check the checklists');
  await banner.getByTestId('setup-step-back').click();
  await expect(page).toHaveURL(new RegExp(`/${LOCALE}/staff/setup$`), { timeout: 60_000 });
  await expect(page.getByTestId('setup-guide')).toBeVisible();

  // Without the guide's link, or with an unknown step, there is no banner.
  // The guide may still be refreshing after the back link; let that settle, then open the page.
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.goto(`/${LOCALE}/staff/checklists/templates?setup=nonsense`).catch(async () => {
    await page.goto(`/${LOCALE}/staff/checklists/templates?setup=nonsense`);
  });
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('setup-step-banner')).toHaveCount(0);
});

test('a team with a second member is done without a hand tick ("just me" is only for one-person companies)', async ({ page }) => {
  const { count } = await db.from('staff_profiles').select('profile_id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID);
  test.skip((count ?? 0) < 2, 'demo company has one staff member');
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  await expect(page.getByTestId('setup-guide')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide-step-team')).toHaveCount(0);
  await expect(page.getByTestId('guide-just-me-team')).toHaveCount(0);
  await page.getByTestId('guide-done-list').locator('summary').click();
  await expect(page.getByTestId('guide-done-item-team')).toBeVisible();
  await expect(page.getByTestId('guide-undo-team')).toHaveCount(0);
});

test('signup explains each field and keeps the login email and the company email apart', async ({ browser, baseURL }) => {
  // Signed out: a fresh context without the manager session. Nothing is submitted.
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const ctx = await browser.newContext({ baseURL, storageState: { cookies: [], origins: [] },
    extraHTTPHeaders: bypass ? { 'x-vercel-protection-bypass': bypass } : {} });
  const page = await ctx.newPage();
  await page.goto(`/${LOCALE}/signup`);
  await expect(page.locator('form')).toBeVisible({ timeout: 60_000 });
  for (const id of ['name', 'companyName', 'email', 'companyEmail', 'password']) {
    await expect(page.getByTestId(`signup-help-${id}`)).toBeVisible();
  }
  await expect(page.getByText('Your email (to log in)')).toBeVisible();
  await page.locator('#email').fill('owner@example.com');
  await expect(page.locator('#companyEmail')).toHaveValue('owner@example.com');
  await page.locator('#companyEmail').fill('info@example.com');
  await page.locator('#email').fill('owner2@example.com');
  await expect(page.locator('#companyEmail')).toHaveValue('info@example.com');
  await ctx.close();
});

test('Team has "Change my login email", which opens the own profile with the email field ready', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/team`);
  const link = page.getByTestId('team-change-login-email');
  await expect(link).toBeVisible({ timeout: 60_000 });
  await link.click();
  await expect(page.getByTestId('staff-email')).toBeFocused({ timeout: 60_000 });
  expect(page.url()).not.toContain('edit=email');
  // Nothing is saved: leave without saving.
});

test('the add-ons step explains each add-on; steps of an add-on that is off show as locked', async ({ page }) => {
  await writeState({ seen: true, skipped: [], done: [] });
  await page.goto(`/${LOCALE}/staff/setup`);
  const step = page.getByTestId('guide-step-addons');
  await expect(step).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('guide-badge-addons')).toHaveText('Optional');
  for (const key of ['online_booking', 'digital_contracts']) {
    const row = step.getByTestId(`guide-addon-${key}`);
    await expect(row).toBeVisible();
    const { data: on } = await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: key });
    if (on === true) await expect(row).not.toHaveAttribute('data-state', 'off');
    else await expect(row).toHaveAttribute('data-state', 'off');
    await expect(row).toContainText('Unlocks:');
  }
  // Locked steps match the add-ons that are off.
  const { data: ob } = await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'online_booking' });
  const { data: dc } = await db.rpc('company_has_addon', { p_company_id: DEMO_COMPANY_ID, p_addon_key: 'digital_contracts' });
  await expect(page.getByTestId('guide-locked-widget')).toHaveCount(ob === true ? 0 : 1);
  await expect(page.getByTestId('guide-locked-contract')).toHaveCount(dc === true ? 0 : 1);
  if (ob === true && dc === true) await expect(page.getByTestId('guide-locked')).toHaveCount(0);

  // Opens Your plan with the step banner; "Mark as done" ticks it.
  await expect(page.getByTestId('guide-open-addons')).toHaveAttribute('href', /\/staff\/settings\/billing\?setup=addons&step=\d+&of=\d+#your-plan-addons$/);
  await page.getByTestId('guide-done-addons').click();
  await expect(page.getByTestId('guide-step-addons')).toHaveCount(0, { timeout: 30_000 });
  await expect.poll(async () => (await readState()).done ?? []).toContain('addons');
  // The guide reloads itself after "Mark as done"; retry if that reload interrupts this navigation.
  await expect(async () => {
    await page.goto(`/${LOCALE}/staff/settings/billing?setup=addons&step=3&of=14#your-plan-addons`);
  }).toPass({ timeout: 30_000 });
  await expect(page.getByTestId('setup-step-banner')).toContainText('Choose your add-ons', { timeout: 60_000 });
});
