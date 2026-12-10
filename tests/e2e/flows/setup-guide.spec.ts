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
  await expect(page.getByTestId('guide-open-checklists')).toHaveAttribute('href', `/${LOCALE}/staff/checklists/templates`);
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
  await expect.poll(async () => (await readState()).skipped ?? []).toContain('checklists');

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
