import { test, expect, type Page } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Client groups (Kevin 2026-12-24): on the Customers page a manager ticks clients (or taps Select
// all on a filter) and adds them to "Friends, family & staff", removes them, blocks them with a
// reason or unblocks them. Select all also works on a filter when sending an offer; blocked clients
// still never get offers. Demo companies only: three "E2E-Groups-<run>" clients, deleted afterwards.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const NAME = (tag: string) => `E2E-Groups-${RUN}-${tag}`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let manager = false;
const ids = { a: '', b: '', c: '' };

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  const { data: { user } } = await db.auth.getUser();
  const { data: me } = await db.from('staff_profiles').select('role, can_manage').eq('auth_user_id', user!.id).single();
  manager = me!.role === 'admin' || me!.can_manage === true;
  for (const key of ['a', 'b', 'c'] as const) {
    const res = await db.from('customers')
      .insert({ company_id: DEMO_COMPANY_ID, full_name: NAME(key), email: `e2e-groups-${key}-${RUN}@example.com` })
      .select('id').single();
    expect(res.error).toBeNull();
    ids[key] = res.data!.id as string;
  }
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('full_name', `E2E-Groups-${RUN}-%`);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

async function flags(id: string) {
  const { data, error } = await db.from('customers').select('friends_family_at, do_not_contact_at, do_not_contact_reason').eq('id', id).single();
  expect(error).toBeNull();
  return data!;
}

async function openList(page: Page) {
  await page.goto(`/${LOCALE}/staff/customers`);
  await expect(page.getByTestId('customers-more')).toBeVisible({ timeout: 60_000 });
  await page.locator('input[type="text"]').first().fill(RUN); // only this run's three clients
  await expect(page.locator(`[data-testid="customer-row-${ids.c}"]:visible, [data-testid="customer-card-${ids.c}"]:visible`)).toBeVisible({ timeout: 30_000 });
}

test('group clients: add to and remove from Friends, family & staff, block with a reason and unblock', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  await openList(page);
  // Quick tidy (2026-12-31): Group clients sits under the "⋯" menu.
  await page.getByTestId('customers-more').locator('summary').click();
  await page.getByTestId('group-start').click();
  await expect(page.getByTestId('group-help')).toBeVisible();

  // Tick two clients and add them to the group.
  for (const id of [ids.a, ids.b]) await page.locator(`[data-testid="offer-pick-${id}"]:visible`).check();
  await expect(page.getByTestId('group-count')).toHaveAttribute('data-count', '2');
  await page.getByTestId('group-family-add').click();
  await expect(page.getByTestId('group-result')).toContainText('2 clients updated', { timeout: 30_000 });
  await expect.poll(async () => !!(await flags(ids.a)).friends_family_at, { timeout: 30_000 }).toBe(true);
  expect((await flags(ids.b)).friends_family_at).not.toBeNull();
  expect((await flags(ids.c)).friends_family_at).toBeNull();
  await expect(page.locator(`[data-testid="customer-family-${ids.a}"]:visible`)).toHaveText('Friends, family & staff');

  // The Friends filter shows them; Select all on the filter, then remove both.
  await page.getByTestId('customers-filter-family').click();
  await expect(page.getByTestId('customers-group-filtered')).toHaveAttribute('data-count', '2');
  await page.getByTestId('offer-pick-all-filtered').click();
  await expect(page.getByTestId('group-count')).toHaveAttribute('data-count', '2');
  await page.getByTestId('group-family-remove').click();
  await expect(page.getByTestId('group-result')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await flags(ids.a)).friends_family_at, { timeout: 30_000 }).toBeNull();
  expect((await flags(ids.b)).friends_family_at).toBeNull();
  await expect(page.getByTestId('customers-filter-empty')).toBeVisible();

  // Block one client with a reason; cancelling first changes nothing.
  await page.getByTestId('customers-filter-all').click();
  await page.locator(`[data-testid="offer-pick-${ids.c}"]:visible`).check();
  await page.getByTestId('group-block').click();
  await page.getByTestId('group-block-cancel').click();
  expect((await flags(ids.c)).do_not_contact_at).toBeNull();
  await page.getByTestId('group-block').click();
  await page.getByTestId('group-block-reason').fill('E2E damaged the van');
  await expect(page.getByTestId('group-block-confirm')).toHaveText('Block 1 client');
  await page.getByTestId('group-block-confirm').click();
  await expect(page.getByTestId('group-result')).toContainText('1 client updated', { timeout: 30_000 });
  await expect.poll(async () => (await flags(ids.c)).do_not_contact_reason, { timeout: 30_000 }).toBe('E2E damaged the van');
  expect((await flags(ids.c)).do_not_contact_at).not.toBeNull();
  await expect(page.locator(`[data-testid="customer-dnc-${ids.c}"]:visible`)).toBeVisible();

  // Blocked clients can be ticked while grouping (so they can be unblocked).
  await page.getByTestId('customers-filter-blocked').click();
  await expect(page.locator(`[data-testid="offer-pick-${ids.c}"]:visible`)).toBeEnabled();
  await page.getByTestId('offer-pick-all-filtered').click();
  await page.getByTestId('group-unblock').click();
  await expect(page.getByTestId('group-result')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await flags(ids.c)).do_not_contact_at, { timeout: 30_000 }).toBeNull();
  expect((await flags(ids.c)).do_not_contact_reason).toBeNull();
});

test('send an offer to a group: Select all on the Friends filter skips blocked clients', async ({ page }) => {
  test.skip(!manager, 'the e2e login is not a manager');
  const stamp = new Date().toISOString();
  expect((await db.from('customers').update({ friends_family_at: stamp }).eq('company_id', DEMO_COMPANY_ID).in('id', [ids.a, ids.b])).error).toBeNull();
  expect((await db.from('customers').update({ do_not_contact_at: stamp }).eq('company_id', DEMO_COMPANY_ID).eq('id', ids.a)).error).toBeNull();

  await openList(page);
  await page.getByTestId('customers-filter-family').click();
  await expect(page.getByTestId('customers-group-filtered')).toHaveAttribute('data-count', '2');
  await page.getByTestId('offer-start').click();
  await expect(page.locator(`[data-testid="offer-pick-${ids.a}"]:visible`)).toBeDisabled();
  await page.getByTestId('offer-pick-all-filtered').click();
  await expect(page.getByTestId('offer-count')).toHaveAttribute('data-count', '1');
  await expect(page.locator(`[data-testid="offer-pick-${ids.b}"]:visible`)).toBeChecked();
  await expect(page.getByTestId('offer-write')).toBeVisible();
  // The group buttons are not shown while choosing offer recipients.
  await expect(page.getByTestId('group-bar')).toHaveCount(0);
});

test('group changes stay in the company: another company\'s client is never changed', async () => {
  test.skip(!manager, 'the e2e login is not a manager');
  // The page scopes every update by company_id; RLS also hides other companies' rows.
  const res = await db.from('customers').update({ friends_family_at: new Date().toISOString() })
    .eq('company_id', '00000000-0000-4000-8000-000000000001').in('id', [ids.c]).select('id');
  expect(res.error).toBeNull();
  expect(res.data ?? []).toHaveLength(0);
  expect((await flags(ids.c)).friends_family_at).toBeNull();
});
