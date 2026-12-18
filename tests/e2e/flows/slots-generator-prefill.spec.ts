import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';

// Epic staging check (2026-12-18): Company settings → Rental rules → "Create your slots" was
// pre-filled with 14:00–18:00 pickups and 08:00–11:00 returns for every company, with "Replace my
// current slots" ticked, so one press could overwrite a company's real slots. Now the generator
// starts from the company's own slots, replacing is off by default and asks first (in-app dialog;
// Cancel changes nothing). Demo company only: its slots are saved first and put back afterwards.

const LOCALE = 'en';
type Row = { company_id: string; kind: 'pickup' | 'return'; weekday: number; start_time: string; capacity: number; active: boolean };
let db: SupabaseClient;
let saved: Row[] = [];

test.describe.configure({ mode: 'serial' });

const WEEK = [1, 2, 3, 4, 5];
const KNOWN: Row[] = [
  ...WEEK.flatMap((weekday) => ['09:00', '10:00', '11:00'].map((t) => ({ company_id: DEMO_COMPANY_ID, kind: 'pickup' as const, weekday, start_time: t, capacity: 1, active: true }))),
  ...WEEK.flatMap((weekday) => ['17:00', '18:00'].map((t) => ({ company_id: DEMO_COMPANY_ID, kind: 'return' as const, weekday, start_time: t, capacity: 1, active: true }))),
];

async function setSlots(rows: Row[]) {
  expect((await db.from('booking_slots').delete().eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  if (rows.length) expect((await db.from('booking_slots').insert(rows)).error).toBeNull();
}
async function slotKeys() {
  const { data, error } = await db.from('booking_slots').select('kind, weekday, start_time').eq('company_id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
  return (data ?? []).map((s) => `${s.kind}|${s.weekday}|${String(s.start_time).slice(0, 5)}`).sort();
}
async function openGenerator(page: import('@playwright/test').Page) {
  await page.goto(`/${LOCALE}/staff/company#guest-slots`); // opens the Rental rules tab
  await expect(page.getByTestId('slots-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  const gen = page.getByTestId('slots-generator');
  await gen.scrollIntoViewIfNeeded();
  await expect(gen).toBeVisible();
  return gen;
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data, error } = await db.from('booking_slots').select('company_id, kind, weekday, start_time, capacity, active').eq('company_id', DEMO_COMPANY_ID);
  expect(error).toBeNull();
  saved = (data ?? []) as Row[];
});

test.afterAll(async () => {
  await db.from('booking_slots').delete().eq('company_id', DEMO_COMPANY_ID);
  if (saved.length) await db.from('booking_slots').insert(saved);
});

test('pre-filled from the company\'s own slots, replace off by default', async ({ page }) => {
  await setSlots(KNOWN);
  await openGenerator(page);
  await expect(page.getByTestId('slots-gen-pickupFrom')).toHaveValue('09:00');
  await expect(page.getByTestId('slots-gen-pickupTo')).toHaveValue('12:00'); // last 11:00 + 60 min
  await expect(page.getByTestId('slots-gen-returnFrom')).toHaveValue('17:00');
  await expect(page.getByTestId('slots-gen-returnTo')).toHaveValue('19:00'); // last 18:00 + 60 min
  await expect(page.getByTestId('slots-gen-minutes')).toHaveValue('60');
  await expect(page.getByTestId('slots-gen-replace')).not.toBeChecked();
  await expect(page.getByTestId('slots-gen-preview')).toContainText('09:00, 10:00, 11:00');
  await expect(page.getByTestId('slots-gen-preview')).toContainText('17:00, 18:00');
});

test('replacing asks first; Cancel changes nothing, OK replaces', async ({ page }) => {
  await setSlots(KNOWN);
  const before = await slotKeys();
  await openGenerator(page);
  let nativeDialog = false;
  page.on('dialog', async (d) => { nativeDialog = true; await d.dismiss(); });

  await page.getByTestId('slots-gen-replace').check();
  await page.getByTestId('slots-gen-create').click();
  const dialog = page.getByTestId('confirm-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('25');
  await page.getByTestId('confirm-cancel').click();
  await expect(dialog).toHaveCount(0);
  expect(await slotKeys()).toEqual(before);

  await page.getByTestId('slots-gen-create').click();
  await expect(dialog).toBeVisible();
  await page.getByTestId('confirm-ok').click();
  await expect(dialog).toHaveCount(0);
  // The generator ticks every weekday: the same times now on all 7 days.
  await expect.poll(async () => (await slotKeys()).length, { timeout: 15_000 }).toBe(7 * 3 + 7 * 2);
  expect(nativeDialog).toBe(false);
});

test('no slots yet: the usual defaults, still not replacing', async ({ page }) => {
  await setSlots([]);
  await openGenerator(page);
  await expect(page.getByTestId('slots-gen-pickupFrom')).toHaveValue('14:00');
  await expect(page.getByTestId('slots-gen-pickupTo')).toHaveValue('18:00');
  await expect(page.getByTestId('slots-gen-returnFrom')).toHaveValue('08:00');
  await expect(page.getByTestId('slots-gen-returnTo')).toHaveValue('11:00');
  await expect(page.getByTestId('slots-gen-minutes')).toHaveValue('30');
  await expect(page.getByTestId('slots-gen-replace')).not.toBeChecked();
});
