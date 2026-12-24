import { test, expect } from '@playwright/test';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { daysUntil, pickupReminderDue, pickupReminderEmail } from '../../../lib/booking/pickupReminder';

// Pickup reminder e-mail (migration 187): the rule for "due today", the e-mail text in every
// language, the daily cron is scheduled and locked, and managers switch it on Guest messages
// (moved from Notifications 2026-12-23; saved and restored on the demo company only).

const LOCALE = 'en';
const NOW = Date.parse('2030-06-10T06:00:00Z');
const base = { today: '2030-06-10', days: 3, status: 'confirmed', sentAt: null, createdAt: '2030-05-01T10:00:00Z', now: NOW };

let db: SupabaseClient;
let before: { pickup_reminder_email: boolean; pickup_reminder_days: number } | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data, error } = await db.from('company_settings').select('pickup_reminder_email, pickup_reminder_days').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  before = data as typeof before;
});

test.afterAll(async () => {
  if (before) await db.from('company_settings').update(before).eq('id', DEMO_COMPANY_ID);
});

test('due: 1 to N days ahead, confirmed, not sent, not booked in the last day', () => {
  expect(daysUntil('2030-06-10', '2030-06-13')).toBe(3);
  expect(daysUntil('2030-03-30', '2030-04-02')).toBe(3); // across a month (and clock change)
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-13' })).toBe(true);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-11' })).toBe(true);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-14' })).toBe(false); // too early
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-10' })).toBe(false); // today: too late
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-12', status: 'on_rent' })).toBe(false);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-12', status: 'pending' })).toBe(false);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-12', sentAt: '2030-06-09T08:00:00Z' })).toBe(false);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-12', createdAt: '2030-06-09T20:00:00Z' })).toBe(false);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-20', days: 14 })).toBe(true);
  expect(pickupReminderDue({ ...base, pickupDate: '2030-06-30', days: 99 })).toBe(false); // capped at 14
});

test('the e-mail has the trip page, the check-in link only when given, in all 5 languages', () => {
  for (const lang of ['en', 'sk', 'cs', 'pl', 'de']) {
    const m = JSON.parse(readFileSync(join(process.cwd(), 'messages', `${lang}.json`), 'utf8')).pickupReminderEmail as Record<string, string>;
    const t = (k: string, v: Record<string, string> = {}) => {
      expect(m[k], `${lang}.${k}`).toBeTruthy();
      return m[k].replace(/\{(\w+)\}/g, (_, n) => v[n] ?? `{${n}}`);
    };
    const input = {
      guestName: 'Eva', companyName: 'Alpine', vehicleName: 'Van 1', pickupDate: '12 June 2030', pickupTime: '10:00',
      address: 'Main 1, Bratislava', phone: '+421 900 000 000', tripUrl: 'https://app.test/trip', checkinUrl: 'https://app.test/checkin',
    };
    const a = pickupReminderEmail(t, input);
    expect(a.subject).toContain('Alpine');
    expect(a.text).toContain('Eva');
    expect(a.text).toContain('10:00');
    expect(a.text).toContain('https://app.test/trip');
    expect(a.text).toContain('https://app.test/checkin');
    expect(a.text).toContain('+421 900 000 000');
    expect(a.text).not.toMatch(/\{\w+\}/); // every placeholder filled
    const b = pickupReminderEmail(t, { ...input, checkinUrl: null, phone: null, address: null, pickupTime: null });
    expect(b.text).not.toContain('https://app.test/checkin');
    expect(b.text).toContain('https://app.test/trip');
    expect(b.text).not.toMatch(/\{\w+\}/);
  }
});

test('the cron runs every morning and refuses calls without the secret', async ({ request }) => {
  const cfg = JSON.parse(readFileSync(join(process.cwd(), 'vercel.json'), 'utf8')) as { crons: { path: string; schedule: string }[] };
  expect(cfg.crons.find((c) => c.path === '/api/cron/pickup-reminders')?.schedule).toBe('0 8 * * *');
  const res = await request.get('/api/cron/pickup-reminders');
  expect(res.status()).toBe(401);
  const wrong = await request.get('/api/cron/pickup-reminders', { headers: { authorization: 'Bearer nope' } });
  expect(wrong.status()).toBe(401);
});

test('managers switch it on and pick the days on Guest messages', async ({ page }) => {
  await db.from('company_settings').update({ pickup_reminder_email: false, pickup_reminder_days: 3 }).eq('id', DEMO_COMPANY_ID);
  await page.goto(`/${LOCALE}/staff/settings/messages#msg-pickup_reminder`); // opens its card
  const box = page.getByTestId('pickup-email');
  await expect(box).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('pickup-email-on')).not.toBeChecked();
  await expect(page.getByTestId('pickup-email-days')).toBeDisabled();

  await page.getByTestId('pickup-email-on').check();
  await page.getByTestId('pickup-email-days').selectOption('5');
  await page.getByTestId('pickup-email-save').click();
  await expect(page.getByTestId('pickup-email-saved')).toBeVisible({ timeout: 15_000 });
  const { data } = await db.from('company_settings').select('pickup_reminder_email, pickup_reminder_days').eq('id', DEMO_COMPANY_ID).single();
  expect(data).toEqual({ pickup_reminder_email: true, pickup_reminder_days: 5 });

  // The database keeps the days between 1 and 14.
  expect((await db.from('company_settings').update({ pickup_reminder_days: 30 }).eq('id', DEMO_COMPANY_ID)).error).not.toBeNull();

  await page.reload();
  await expect(page.getByTestId('pickup-email')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
  await expect(page.getByTestId('pickup-email-on')).toBeChecked();
  await expect(page.getByTestId('pickup-email-days')).toHaveValue('5');
});
