import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';

// One name for the handover checklist: the checklist is "Handover" everywhere ('pickup' is only an
// internal type code, see lib/checklists/handoverStage.ts); "pickup" stays for the date and time.
// Makes one test booking in the demo company and deletes it afterwards.

const LOCALES = ['en', 'sk', 'cs', 'de', 'pl'];
const get = (o: unknown, k: string) => k.split('.').reduce<unknown>((a, p) => (a as Record<string, unknown>)?.[p], o) as string;

test('every language labels the pickup-type checklist the same as the handover one', () => {
  for (const loc of LOCALES) {
    const m = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'messages', `${loc}.json`), 'utf-8'));
    for (const [a, b] of [
      ['staff.checklistsPage.checklistTypes.pickup', 'staff.checklistsPage.checklistTypes.handover'],
      ['bookingDetail.checklists.systemTypes.pickup', 'bookingDetail.checklists.systemTypes.handover'],
      ['checklistTypeLabels.pickup', 'checklistTypeLabels.handover'],
      ['checklistDetail.type_pickup', 'checklistDetail.type_handover'],
    ]) expect(get(m, a), `${loc}: ${a}`).toBe(get(m, b));
  }
});

test.describe('on a booking', () => {
  test.describe.configure({ mode: 'serial' });
  let db: SupabaseClient;
  let tb: TestBooking;

  test.beforeAll(async () => {
    db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
    tb = await createTestBooking(db);
  });
  test.afterAll(async () => {
    if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  });

  test('the booking calls its first checklist "Handover", never "Pickup"', async ({ page }) => {
    // Companies can name their own templates; the label only comes from us for system templates.
    const inst = await db.from('checklist_instances').select('template:checklist_templates!checklist_instances_template_id_fkey(is_system)')
      .eq('id', tb.handoverId).eq('company_id', DEMO_COMPANY_ID).single();
    const rel = inst.data?.template as { is_system?: boolean } | { is_system?: boolean }[] | null | undefined;
    const system = (Array.isArray(rel) ? rel[0] : rel)?.is_system === true;

    await page.goto(`/en/staff/bookings/${tb.bookingId}`);
    const section = page.locator('#booking-checklists');
    await expect(section).toBeVisible({ timeout: 60_000 });
    await expect(section).not.toContainText(/Pickup Preparation/i);
    if (system) await expect(section).toContainText('Handover Checklist');
  });
});
