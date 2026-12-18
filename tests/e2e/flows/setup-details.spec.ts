import { test, expect } from '@playwright/test';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { generateSlotTimes } from '../../../lib/guest/slots';
import { reminderMessage, defaultReminderMessage } from '../../../lib/whatsapp/reminderDefaults';

// PR 3 (Epic setup items 4, 5, 15, 16, 17): slots from opening hours, ready-made reminder messages
// with insert buttons, a photo preview on the new-van page, calendar sync behind a question, and an
// optional registration plate. The demo company's slots, reminder texts and van are put back
// afterwards. Demo companies only.

const LOCALE = 'en';
const NO_INSTALL_BANNER = () => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } };
// 1×1 transparent PNG
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64');

test.describe.configure({ mode: 'serial' });

type SlotRow = { company_id: string; kind: string; weekday: number; start_time: string; capacity: number; active: boolean };
let db: SupabaseClient;
let savedSlots: SlotRow[] | null = null;
let savedTemplates: Record<string, unknown> | null = null;
let van: { id: string; registration_plate: string | null } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  const s = await db.from('booking_slots').select('company_id, kind, weekday, start_time, capacity, active').eq('company_id', DEMO_COMPANY_ID);
  if (s.error) throw s.error;
  savedSlots = s.data as SlotRow[];
  const t = await db.from('company_settings').select('pre_arrival_whatsapp_template, return_prep_whatsapp_template').eq('id', DEMO_COMPANY_ID).single();
  if (t.error) throw t.error;
  savedTemplates = t.data as Record<string, unknown>;
});

test.afterAll(async () => {
  if (!db) return;
  if (savedSlots) {
    await db.from('booking_slots').delete().eq('company_id', DEMO_COMPANY_ID);
    if (savedSlots.length) await db.from('booking_slots').insert(savedSlots);
  }
  if (savedTemplates) await db.from('company_settings').update(savedTemplates).eq('id', DEMO_COMPANY_ID);
  if (van) await db.from('vehicles').update({ registration_plate: van.registration_plate }).eq('id', van.id).eq('company_id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(NO_INSTALL_BANNER);
});

test('slot times: from–to in steps of one handover; one fixed time; bad input gives none', () => {
  expect(generateSlotTimes('14:00', '16:00', 30)).toEqual(['14:00', '14:30', '15:00', '15:30']);
  expect(generateSlotTimes('15:00', '15:00', 30)).toEqual(['15:00']);
  expect(generateSlotTimes('16:00', '14:00', 30)).toEqual([]);
  expect(generateSlotTimes('9:00', '12:00', 30)).toEqual([]);
  expect(generateSlotTimes('08:00', '12:00', 5)).toEqual([]);
});

test('reminder messages: the ready-made one unless the company wrote its own', () => {
  expect(reminderMessage(null, 'pre_arrival', 'sk')).toBe(defaultReminderMessage('pre_arrival', 'sk'));
  expect(reminderMessage('  ', 'return_prep', 'de')).toBe(defaultReminderMessage('return_prep', 'de'));
  expect(reminderMessage('Own text', 'pre_arrival', 'en')).toBe('Own text');
  expect(defaultReminderMessage('pre_arrival', 'xx')).toBe(defaultReminderMessage('pre_arrival', 'en'));
  for (const l of ['en', 'de', 'sk', 'pl', 'cs']) expect(defaultReminderMessage('pre_arrival', l)).toContain('{guest_link}');
});

test('slots generator fills the ticked days from opening hours', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#guest-slots`);
  const gen = page.getByTestId('slots-generator');
  await expect(page.getByTestId('slots-settings')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await gen.getByTestId('slots-gen-pickupFrom').fill('14:00');
  await gen.getByTestId('slots-gen-pickupTo').fill('16:00');
  await gen.getByTestId('slots-gen-returnFrom').fill('09:00');
  await gen.getByTestId('slots-gen-returnTo').fill('10:00');
  await gen.getByTestId('slots-gen-minutes').fill('60');
  await gen.getByTestId('slots-gen-staff').fill('2');
  for (const d of [6, 7]) await gen.getByTestId(`slots-gen-day-${d}`).uncheck();
  await expect(gen.getByTestId('slots-gen-preview')).toContainText('14:00, 15:00');
  // Replacing is off by default and asks first when there are slots to replace (PR #183).
  await expect(gen.getByTestId('slots-gen-replace')).not.toBeChecked();
  await gen.getByTestId('slots-gen-replace').check();
  await gen.getByTestId('slots-gen-create').click();
  const confirm = page.getByTestId('confirm-dialog');
  await expect(confirm.or(page.getByTestId('slots-msg'))).toBeVisible({ timeout: 30_000 });
  if (await confirm.count()) await page.getByTestId('confirm-ok').click();
  await expect(page.getByTestId('slots-msg')).toHaveAttribute('data-ok', 'true', { timeout: 30_000 });

  const { data } = await db.from('booking_slots').select('kind, weekday, start_time, capacity').eq('company_id', DEMO_COMPANY_ID);
  const rows = data ?? [];
  expect(rows.filter((r) => r.kind === 'pickup')).toHaveLength(5 * 2);
  expect(rows.filter((r) => r.kind === 'return')).toHaveLength(5 * 1);
  expect(rows.every((r) => r.capacity === 2 && r.weekday <= 5)).toBe(true);
  // Single slots can still be added by hand.
  await expect(page.getByTestId('slots-add-one')).toBeVisible();
});

test('reminder message starts ready-made; insert buttons and preview; Unfolding alone is no edit', async ({ page }) => {
  const up = await db.from('company_settings').update({ pre_arrival_whatsapp_template: null }).eq('id', DEMO_COMPANY_ID);
  expect(up.error).toBeNull();
  await page.goto(`/${LOCALE}/staff/company#reminders`);
  await expect(page.getByTestId('company-form-fields')).not.toHaveAttribute('disabled', { timeout: 60_000 });
  await page.getByTestId('reminder-edit-pre-arrival').click();
  const box = page.locator('#pre_arrival_template');
  await expect(box).toHaveValue(defaultReminderMessage('pre_arrival', 'en'));
  await expect(page.getByTestId('reminder-msg-ready-pre_arrival')).toBeVisible();
  const bar = page.getByTestId('company-save-bar');
  if (await bar.count()) await expect(bar).toHaveAttribute('data-dirty', 'false');

  await box.click();
  await box.press('End');
  await page.getByTestId('reminder-insert-pre_arrival-booking_code').click();
  await expect(box).toHaveValue(/\{booking_code\}/);
  await expect(page.getByTestId('reminder-preview-pre_arrival')).toContainText('CF-1024');
  await expect(page.getByTestId('reminder-reset-pre_arrival')).toBeVisible();
  await page.getByTestId('reminder-reset-pre_arrival').click();
  await expect(box).toHaveValue(defaultReminderMessage('pre_arrival', 'en'));
});

test('new van: plate is optional and the chosen photo shows before saving', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/new`);
  const plate = page.getByTestId('vehicle-plate');
  await expect(plate).toBeVisible({ timeout: 60_000 });
  await expect(plate).not.toHaveAttribute('required', /.*/);
  await page.locator('#photo').setInputFiles({ name: 'van.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByTestId('vehicle-photo-preview')).toBeVisible();
  await page.getByTestId('vehicle-photo-remove').click();
  await expect(page.getByTestId('vehicle-photo-preview')).toHaveCount(0);
});

test('new van: seats can be entered and are sent with the van', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/vehicles/new`);
  const seats = page.getByTestId('vehicle-seats');
  await expect(seats).toBeVisible({ timeout: 60_000 });
  await expect(seats).toHaveAttribute('max', '20');
  // The save is caught before the server: nothing is created in the demo company.
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/staff/vehicles', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    sent = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'e2e_stop' }) });
  });
  await page.locator('#name').fill('E2E seats van');
  await page.locator('#make').fill('Fiat');
  await page.locator('#model').fill('Ducato');
  await page.locator('#year').fill('2024');
  await seats.fill('4');
  const submit = page.locator('button[type="submit"]');
  test.skip(await submit.isDisabled(), 'the demo company is over its van limit');
  await submit.click();
  // A demo company at its van limit stops before sending; then there is nothing to check.
  const limit = page.getByText(/Vehicle limit reached|over its plan limit/);
  await expect.poll(async () => (sent ? 'sent' : (await limit.count()) ? 'limit' : ''), { timeout: 20_000 }).not.toBe('');
  test.skip(!sent, 'the demo company is at its van limit');
  expect(sent!.seats).toBe(4);
});

test('a van without a plate shows "Plate to follow"; calendar sync waits behind a question', async ({ page }) => {
  const { data, error } = await db.from('vehicles').select('id, registration_plate').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  if (error) throw error;
  van = { id: data.id as string, registration_plate: data.registration_plate as string | null };
  const up = await db.from('vehicles').update({ registration_plate: null }).eq('id', van.id).eq('company_id', DEMO_COMPANY_ID);
  expect(up.error).toBeNull();

  await page.goto(`/${LOCALE}/staff/vehicles/${van.id}`);
  await expect(page.getByText('Plate to follow').first()).toBeVisible({ timeout: 60_000 });

  await page.goto(`/${LOCALE}/staff/vehicles/${van.id}/edit`);
  await expect(page.getByTestId('vehicle-other-calendar')).toBeVisible({ timeout: 60_000 });
  const url = page.getByPlaceholder('https://…/calendar.ics');
  const src = await db.from('vehicle_calendar_sources').select('ical_url').eq('vehicle_id', van.id).maybeSingle();
  if (!src.data?.ical_url) {
    await expect(page.getByTestId('vehicle-other-calendar-no')).toBeChecked();
    await expect(url).toHaveCount(0);
    await page.getByTestId('vehicle-other-calendar-yes').check();
  }
  await expect(url).toBeVisible();
});

test('checklists: walkthrough opens from the setup guide; elsewhere behind one link', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/checklists/templates?setup=checklists&step=5&of=9`);
  const box = page.getByTestId('checklists-walkthrough');
  await expect(box).toBeVisible({ timeout: 60_000 });
  for (const k of ['what', 'items', 'ready', 'own']) await expect(page.getByTestId(`checklists-walkthrough-${k}`)).toBeVisible();
  await expect(page.getByTestId('checklists-walkthrough-back')).toHaveAttribute('href', `/${LOCALE}/staff/setup#checklists`);

  await page.goto(`/${LOCALE}/staff/checklists/templates`);
  await expect(page.getByTestId('checklists-walkthrough-open')).toBeVisible({ timeout: 60_000 });
  await expect(box).toHaveCount(0);
  await page.getByTestId('checklists-walkthrough-open').click();
  await expect(box).toBeVisible();
  await expect(page.getByTestId('checklists-walkthrough-back')).toHaveCount(0);
});
