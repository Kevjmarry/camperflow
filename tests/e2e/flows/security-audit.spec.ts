import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions } from '../fixtures/booking-page';

// Security audit 2026-12-06 (migration 135 + app guards):
// - checklist evidence can't be listed without a login; public photo links still work
// - staff can't put logos or vehicle photos into another company's folder
// - staff still read their own checklist templates
// - a template with completed checklists can't be deleted, and neither can a booking with one
// - the widget enquiry ignores bot-speed submissions and refuses oversized fields
// Demo companies only. Everything made here is removed afterwards. Nothing is uploaded to the
// other demo company: those uploads are expected to be refused.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const OTHER_COMPANY_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]);

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking | null = null;
let templateId: string | null = null;
let instanceId: string | null = null;
const evidencePath = `${DEMO_COMPANY_ID}/e2e-security-${RUN}/general/check.jpg`;
let evidenceUploaded = false;
let logoPath: string | null = null;

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

test.afterAll(async () => {
  if (evidenceUploaded) await db.storage.from('checklist-evidence').remove([evidencePath]);
  if (logoPath) await db.storage.from('company-logos').remove([logoPath]);
  if (instanceId) await db.from('checklist_instances').update({ status: 'pending', completed_at: null }).eq('id', instanceId).eq('company_id', DEMO_COMPANY_ID);
  if (templateId) {
    await db.from('checklist_instances').delete().eq('template_id', templateId).eq('company_id', DEMO_COMPANY_ID);
    await db.from('checklist_templates').delete().eq('id', templateId).eq('company_id', DEMO_COMPANY_ID);
  }
  if (tb) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
});

test('checklist evidence: staff see their own folder, anonymous visitors cannot list it, public links still work', async ({ request }) => {
  const up = await db.storage.from('checklist-evidence').upload(evidencePath, BYTES, { contentType: 'image/jpeg', upsert: false });
  expect(up.error, up.error?.message).toBeNull();
  evidenceUploaded = true;
  const folder = evidencePath.split('/').slice(0, 3).join('/');

  const staffList = await db.storage.from('checklist-evidence').list(folder);
  expect(staffList.error).toBeNull();
  expect((staffList.data ?? []).map((f) => f.name)).toContain('check.jpg');

  const anonList = await anon.storage.from('checklist-evidence').list(folder);
  expect(anonList.data ?? []).toHaveLength(0);
  const anonRoot = await anon.storage.from('checklist-evidence').list(DEMO_COMPANY_ID, { limit: 5 });
  expect(anonRoot.data ?? []).toHaveLength(0);

  // Guest pages show photos by public link; that must keep working.
  const publicUrl = anon.storage.from('checklist-evidence').getPublicUrl(evidencePath).data.publicUrl;
  const res = await request.get(publicUrl);
  expect(res.status()).toBe(200);
});

test('company logos: only into your own company folder', async () => {
  const foreign = await db.storage.from('company-logos').upload(`${OTHER_COMPANY_ID}/e2e-${RUN}.jpg`, BYTES, { contentType: 'image/jpeg' });
  expect(foreign.error, 'upload into another company folder must be refused').not.toBeNull();

  logoPath = `${DEMO_COMPANY_ID}/e2e-${RUN}.jpg`;
  const own = await db.storage.from('company-logos').upload(logoPath, BYTES, { contentType: 'image/jpeg' });
  expect(own.error, own.error?.message).toBeNull();
});

test('vehicle photos: only into folders of your own vehicles', async () => {
  const foreign = await db.storage.from('vehicle-photos').upload(`${crypto.randomUUID()}/e2e-${RUN}.jpg`, BYTES, { contentType: 'image/jpeg' });
  expect(foreign.error, 'upload into a folder that is not one of our vehicles must be refused').not.toBeNull();

  // Own vehicle: allowed. A fixed name, so repeated runs don't pile up files: the first run stores
  // it, later runs get "already exists" (which is not a permission error).
  const { data: v } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  const own = await db.storage.from('vehicle-photos').upload(`${v!.id}/e2e-policy-check.jpg`, BYTES, { contentType: 'image/jpeg' });
  if (own.error) expect(own.error.message).toMatch(/exists|duplicate/i);
});

// Migration 167: logos and vehicle photos can't be listed without a login; staff list only their own.
test('company logos and vehicle photos: no anonymous listing, staff list their own, public links still work', async ({ request }) => {
  const { data: v } = await db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1).single();
  const logoName = logoPath!.split('/').pop()!;

  const anonLogos = await anon.storage.from('company-logos').list(DEMO_COMPANY_ID, { limit: 5 });
  expect(anonLogos.data ?? []).toHaveLength(0);
  const anonPhotos = await anon.storage.from('vehicle-photos').list(v!.id, { limit: 5 });
  expect(anonPhotos.data ?? []).toHaveLength(0);

  const staffLogos = await db.storage.from('company-logos').list(DEMO_COMPANY_ID, { search: logoName });
  expect(staffLogos.error).toBeNull();
  expect((staffLogos.data ?? []).map((f) => f.name)).toContain(logoName);
  const staffPhotos = await db.storage.from('vehicle-photos').list(v!.id, { search: 'e2e-policy-check' });
  expect(staffPhotos.error).toBeNull();
  expect((staffPhotos.data ?? []).map((f) => f.name)).toContain('e2e-policy-check.jpg');
  const otherLogos = await db.storage.from('company-logos').list(OTHER_COMPANY_ID, { limit: 5 });
  expect(otherLogos.data ?? [], 'staff must not list another company\'s logos').toHaveLength(0);

  for (const [bucket, path] of [['company-logos', logoPath!], ['vehicle-photos', `${v!.id}/e2e-policy-check.jpg`]] as const) {
    const res = await request.get(anon.storage.from(bucket).getPublicUrl(path).data.publicUrl);
    expect(res.status(), `${bucket} public link`).toBe(200);
  }
});

test('staff still read their own checklist templates and items', async () => {
  const { data: templates, error } = await db.from('checklist_templates').select('id').eq('company_id', DEMO_COMPANY_ID).limit(5);
  expect(error).toBeNull();
  expect((templates ?? []).length).toBeGreaterThan(0);
  const items = await db.from('checklist_template_items').select('id').in('template_id', templates!.map((t) => t.id)).limit(1);
  expect(items.error).toBeNull();
});

test('a template with a completed checklist cannot be deleted, and neither can its booking', async ({ page }) => {
  tb = await createTestBooking(db);
  const tpl = await db.from('checklist_templates')
    .insert({ company_id: DEMO_COMPANY_ID, name: `E2E security ${RUN}`, scope: 'vehicle', type: 'post_season', active: false })
    .select('id').single();
  expect(tpl.error, tpl.error?.message).toBeNull();
  templateId = tpl.data!.id as string;
  const inst = await db.from('checklist_instances')
    .insert({ company_id: DEMO_COMPANY_ID, booking_id: tb.bookingId, template_id: templateId, checklist_type: 'post_season', status: 'completed', completed_at: new Date().toISOString() })
    .select('id').single();
  expect(inst.error, inst.error?.message).toBeNull();
  instanceId = inst.data!.id as string;

  // Template: refused while a completed checklist uses it.
  const refused = await page.request.delete(`/api/staff/checklists/templates/${templateId}`);
  expect(refused.status()).toBe(409);
  expect((await refused.json()).error).toBe('has_completed_checklists');
  const still = await db.from('checklist_instances').select('id').eq('id', instanceId).maybeSingle();
  expect(still.data?.id).toBe(instanceId);

  // Booking: the Delete button explains why it can't delete, and the booking stays.
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  await openBookingActions(page); // Usability PR 4: Delete is at the bottom of the More menu
  const del = page.getByTestId('booking-delete');
  await expect(del).toBeVisible({ timeout: 60_000 });
  await del.click();
  await expect(page.getByTestId('booking-detail-error')).toContainText(/signed contract or a (started or )?completed checklist/, { timeout: 15_000 });
  const booking = await db.from('bookings').select('id').eq('id', tb.bookingId).maybeSingle();
  expect(booking.data?.id).toBe(tb.bookingId);

  // Reopened (no completed checklist left): the template can be deleted as before.
  const reopen = await db.from('checklist_instances').update({ status: 'pending', completed_at: null }).eq('id', instanceId).eq('company_id', DEMO_COMPANY_ID).select('id');
  expect(reopen.error, reopen.error?.message).toBeNull();
  const ok = await page.request.delete(`/api/staff/checklists/templates/${templateId}`);
  expect(ok.status()).toBe(200);
  templateId = null;
  instanceId = null;
});

test('widget enquiry: bot-speed submissions are ignored and oversized fields refused', async ({ request }) => {
  const base = {
    companyId: DEMO_COMPANY_ID, pickupDate: '2031-06-01', returnDate: '2031-06-08',
    name: `E2E Security ${RUN}`, email: 'e2e@example.com', message: 'test',
  };
  // Sent faster than a person could fill the form: answered as success, nothing is sent.
  const fast = await request.post('/api/widget/enquiry', { data: { ...base, startedAt: Date.now() } });
  expect(fast.status()).toBe(200);
  expect(await fast.json()).toEqual({ success: true });
  // Hidden field filled in (bots): same quiet success.
  const bot = await request.post('/api/widget/enquiry', { data: { ...base, startedAt: Date.now() - 60_000, website: 'x' } });
  expect(await bot.json()).toEqual({ success: true });
  // Oversized message: refused before anything is looked up or sent.
  const big = await request.post('/api/widget/enquiry', { data: { ...base, startedAt: Date.now() - 60_000, message: 'x'.repeat(5001) } });
  expect(big.status()).toBe(400);
});
