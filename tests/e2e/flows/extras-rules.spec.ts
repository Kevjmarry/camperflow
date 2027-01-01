import { test, expect } from '@playwright/test';
import { deflateSync } from 'zlib';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Extras phase 6 (migration 119): photos, "needs" / "not with" rules, extras that need approval.
// - The database keeps rules to the company's own extras and refuses requests that break them
//   (package contents count as booked).
// - The widget adds what an extra needs, greys out what it can't go with, shows photos and
//   "on request" extras.
// - Managers set rules, approval and a photo on the Pricing page.
// - Managers approve or decline (with a reason) on requests and bookings; a decision on the
//   request carries over to its booking. Anonymous visitors can't read or decide.
// - The staff editor warns about broken rules but still saves.
// Demo companies only. Everything is named "E2E-RULES-…" and deleted afterwards; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const BASE = Date.UTC(2096, 0, 1) + (Math.floor(Date.now() / 2048) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean } | null = null;
const ids: Record<'A' | 'B' | 'C' | 'X', string> = { A: '', B: '', C: '', X: '' };
const charges: string[] = [];
let pkg = '';
const bookings: string[] = [];
const photos: string[] = [];

function crc32(buf: Buffer): number {
  let c = ~0;
  for (const b of buf) { c ^= b; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
function png(): Buffer {
  const w = 16, h = 16;
  const rows: number[] = [];
  for (let y = 0; y < h; y++) { rows.push(0); for (let x = 0; x < w; x++) rows.push(40, 120, 200, 255); }
  const chunk = (type: string, data: Buffer) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
    return Buffer.concat([len, t, data, crc]);
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: settings } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: settings!.widget_public_enabled, booking_requests_enabled: settings!.booking_requests_enabled };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  vehicleId = vehicles![0].id;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  for (const key of ['A', 'B', 'C', 'X'] as const) {
    const x = await db.from('extras').insert({
      company_id: DEMO_COMPANY_ID, item_type: key === 'X' ? 'service' : 'counted', name_i18n: { en: `E2E-RULES-${key}-${RUN}` },
      needs_approval: key === 'X', on_checklist: false,
    }).select('id').single();
    expect(x.error).toBeNull();
    ids[key] = x.data!.id;
    const c = await db.from('booking_charges').insert({
      company_id: DEMO_COMPANY_ID, kind: 'extra', catalog_extra_id: x.data!.id, name_i18n: { en: `E2E-RULES-charge-${RUN}` },
      calc: 'per_booking', amount: 10, max_quantity: 1, active: true,
    }).select('id').single();
    expect(c.error).toBeNull();
    charges.push(c.data!.id);
  }
  // A needs B; C can't go with A. The package contains C.
  expect((await db.from('extras').update({ requires: [ids.B] }).eq('id', ids.A).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('extras').update({ excludes: [ids.A] }).eq('id', ids.C).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-RULES-pkg-${RUN}` }, calc: 'per_booking', amount: 50, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id;
  charges.push(pkg);
  expect((await db.from('booking_package_items').insert({ company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: ids.C, quantity: 1 })).error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  for (const id of bookings) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-RULES-%');
  if (charges.length) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).in('package_id', charges);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).in('id', charges);
  }
  const extras = Object.values(ids).filter(Boolean);
  if (extras.length) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).in('id', extras);
  if (photos.length) await db.storage.from('extra-photos').remove(photos);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

async function submit(from: number, who: string, extras: Record<string, number>, packageId: string | null = null) {
  return anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(from), p_return_date: d(from + 2),
    p_guest_name: `E2E-RULES-${who}-${RUN}`, p_guest_email: `e2e+rules-${who}-${RUN}@example.com`, p_locale: 'en',
    p_terms_document_id: await demoTermsId(db), p_extras: extras, p_package_id: packageId, p_adults: 1, p_children: 0,
  });
}

test('the database keeps rules to the company and refuses requests that break them', async () => {
  // Unknown ids and the extra itself are dropped; one extra can't be in both lists.
  expect((await db.from('extras').update({ requires: [ids.B, 'e2e-no-such-extra', ids.A] }).eq('id', ids.A).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('extras').select('requires').eq('id', ids.A).single()).data!.requires).toEqual([ids.B]);
  expect((await db.from('extras').update({ excludes: [ids.B] }).eq('id', ids.A).eq('company_id', DEMO_COMPANY_ID)).error).not.toBeNull();

  // A without B, A with C, A + B with the package (which contains C): refused, nothing saved.
  for (const [who, extras, p] of [['a', { [ids.A]: 1 }, null], ['b', { [ids.A]: 1, [ids.B]: 1, [ids.C]: 1 }, null], ['c', { [ids.A]: 1, [ids.B]: 1 }, pkg]] as const) {
    const r = await submit(10, who, extras, p);
    expect(r.error?.message, who).toBe('extras_rules');
  }
  expect((await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).like('guest_name', `E2E-RULES-%-${RUN}`)).data).toEqual([]);

  // A with B is fine.
  const ok = await submit(20, 'ok', { [ids.A]: 1, [ids.B]: 1 });
  expect(ok.error).toBeNull();
  expect(ok.data).toMatchObject({ ok: true });
});

test('the widget adds what an extra needs, greys out what it cannot go with, and shows photos', async ({ page }) => {
  const path = `${DEMO_COMPANY_ID}/e2e-rules-${RUN}.png`;
  expect((await db.storage.from('extra-photos').upload(path, png(), { contentType: 'image/png' })).error).toBeNull();
  photos.push(path);
  expect((await db.from('extras').update({ photo_path: path }).eq('id', ids.A).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(40));
  await page.locator('#wf-return').fill(d(42));
  await page.getByTestId('request-adults').fill('1');

  await expect(page.getByTestId(`extra-photo-${ids.A}`).locator('img')).toHaveAttribute('src', /extra-photos/);
  await expect(page.getByTestId(`extra-row-${ids.X}`).getByTestId('extra-on-request')).toBeVisible();

  // Picking A ticks B; C (not with A) is greyed out with a note.
  await page.getByTestId(`extra-qty-${ids.A}`).check();
  await expect(page.getByTestId(`extra-qty-${ids.B}`)).toBeChecked();
  const rowC = page.getByTestId(`extra-row-${ids.C}`);
  await expect(rowC).toHaveAttribute('data-blocked', 'true');
  await expect(rowC.getByTestId('extra-blocked-note')).toContainText(`E2E-RULES-A-${RUN}`);
  await expect(page.getByTestId(`extra-qty-${ids.C}`)).toBeDisabled();

  // Removing B drops A (it needs B); C is free again.
  // Retried: on WebKit the first click can land while the row is still re-rendering.
  await expect(async () => { await page.getByTestId(`extra-qty-${ids.B}`).uncheck({ timeout: 5_000 }); }).toPass({ timeout: 20_000 });
  await expect(page.getByTestId(`extra-qty-${ids.A}`)).not.toBeChecked();
  await expect(rowC).toHaveAttribute('data-blocked', 'false');

  // Choosing the package (it contains C) drops A and greys it out.
  await page.getByTestId(`extra-qty-${ids.A}`).check();
  await page.getByTestId(`package-${pkg}`).check();
  await expect(page.getByTestId(`extra-qty-${ids.A}`)).not.toBeChecked();
  await expect(page.getByTestId(`extra-row-${ids.A}`)).toHaveAttribute('data-blocked', 'true');
});

test('managers set rules, approval and a photo on the Pricing page', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId(`catalog-extra-${ids.B}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByTestId('catalog-extra-toggle').click();
  await card.getByTestId('catalog-advanced').locator('summary').first().click();

  await card.getByTestId('catalog-rules').locator('summary').click();
  await card.getByTestId(`catalog-excludes-${ids.X}`).check();
  await expect(card.getByTestId(`catalog-requires-${ids.X}`)).toBeDisabled();
  await card.getByTestId('catalog-needs-approval').check();
  await card.getByTestId('catalog-save').click();
  // Saving reloads the list, so the card remounts and its 'saved' note goes with it: check the database instead.
  await expect.poll(async () => (await db.from('extras').select('excludes, needs_approval').eq('id', ids.B).single()).data)
    .toEqual({ excludes: [ids.X], needs_approval: true });
  expect((await db.from('extras').update({ excludes: [], needs_approval: false }).eq('id', ids.B).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();

  // Photo: added, shown, removed.
  const fresh = page.getByTestId(`catalog-extra-${ids.B}`);
  await expect(fresh.getByTestId('catalog-rules')).toHaveCount(0); // remounted, collapsed
  await fresh.getByTestId('catalog-extra-toggle').click();
  await fresh.getByTestId('catalog-advanced').locator('summary').first().click();
  const photo = fresh.getByTestId('catalog-photo');
  await expect(photo).toHaveAttribute('data-has-photo', 'false');
  await photo.getByTestId('catalog-photo-file').setInputFiles({ name: 'b.png', mimeType: 'image/png', buffer: png() });
  await expect(photo).toHaveAttribute('data-has-photo', 'true', { timeout: 20_000 });
  await expect(photo.getByTestId('catalog-photo-img')).toHaveAttribute('src', /extra-photos/);
  const saved = (await db.from('extras').select('photo_path').eq('id', ids.B).single()).data!.photo_path as string;
  expect(saved.startsWith(`${DEMO_COMPANY_ID}/`)).toBe(true);
  await photo.getByTestId('catalog-photo-remove').click();
  await expect(photo).toHaveAttribute('data-has-photo', 'false', { timeout: 20_000 });
  expect((await db.from('extras').select('photo_path').eq('id', ids.B).single()).data!.photo_path).toBeNull();
  // Only the company's own folder.
  expect((await db.storage.from('extra-photos').upload(`00000000-0000-4000-8000-000000000000/e2e-${RUN}.png`, png(), { contentType: 'image/png' })).error).not.toBeNull();
});

test('approvals: decided on the request, carried to the booking, changed there with a reason', async ({ page }) => {
  const sent = await submit(60, 'appr', { [ids.X]: 1 });
  expect(sent.error).toBeNull();
  const requestId = (sent.data as { id: string }).id;

  const items = async (args: Record<string, string | null>) =>
    (await db.rpc('extra_approval_items', { p_booking_id: null, p_request_id: null, ...args })).data as { ok: boolean; items: { extra_id: string; status: string; note: string | null }[] };
  expect((await items({ p_request_id: requestId })).items).toEqual([expect.objectContaining({ extra_id: ids.X, status: 'pending' })]);
  const decide = (args: Record<string, string | null>) => db.rpc('decide_extra_approval', { p_booking_id: null, p_request_id: null, p_note: null, ...args });
  expect((await decide({ p_request_id: requestId, p_extra_id: ids.X, p_status: 'declined', p_note: ' ' })).data).toEqual({ ok: false, error: 'note_required' });
  expect((await decide({ p_request_id: requestId, p_extra_id: ids.A, p_status: 'approved' })).data).toEqual({ ok: false, error: 'not_found' });
  expect((await decide({ p_request_id: requestId, p_extra_id: ids.X, p_status: 'approved' })).data).toEqual({ ok: true });
  expect((await anon.rpc('extra_approval_items', { p_booking_id: null, p_request_id: requestId })).error).not.toBeNull();
  expect((await anon.rpc('decide_extra_approval', { p_booking_id: null, p_request_id: requestId, p_extra_id: ids.X, p_status: 'declined', p_note: 'anon' })).error).not.toBeNull();
  expect((await anon.from('extra_approvals').select('id').limit(1)).data ?? []).toEqual([]);

  // The Requests inbox shows it.
  await page.goto(`/${LOCALE}/staff/requests`);
  const reqCard = page.getByTestId(`request-card-${requestId}`);
  await expect(reqCard.getByTestId('extra-approval')).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
  // Kevin 2026-12-28: the box says it's only about the extra; the request has its own 'Accept or decline' part.
  await expect(reqCard.getByTestId('extra-approvals-only')).toContainText('only about the extra');
  await expect(reqCard.getByTestId('extra-decline')).toHaveText("Don't allow");
  if (await reqCard.getByTestId('confirm-request').count()) {
    await expect(reqCard.getByTestId('request-actions-title')).toHaveText('Accept or decline this request');
    await reqCard.getByTestId('request-decline-open').click(); // Usability PR 4: Decline opens its reason first
    await expect(reqCard.getByTestId('decline-request')).toHaveText('Decline request');
  }

  // A booking made from the request carries the decision; staff decline it there.
  const b = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}RULES-${RUN}`, status: 'draft',
    pickup_at: `${d(60)}T12:00:00Z`, return_at: `${d(62)}T09:00:00Z`, customer_name: 'E2E-RULES', customer_phone: '+000000000',
    staff_metadata: { booking_request: { request_id: requestId } },
  }).select('id').single();
  expect(b.error).toBeNull();
  bookings.push(b.data!.id);
  expect((await items({ p_booking_id: b.data!.id })).items).toEqual([expect.objectContaining({ extra_id: ids.X, status: 'approved' })]);

  await page.goto(`/${LOCALE}/staff/bookings/${b.data!.id}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const row = page.locator(`[data-testid="extra-approval"][data-extra="${ids.X}"]`);
  await expect(row).toHaveAttribute('data-status', 'approved', { timeout: 30_000 });
  await row.getByTestId('extra-decline').click();
  await expect(row.getByTestId('extra-decline-confirm')).toBeDisabled();
  await row.getByTestId('extra-decline-note').fill('E2E no early slot');
  await row.getByTestId('extra-decline-confirm').click();
  await expect(row).toHaveAttribute('data-status', 'declined', { timeout: 20_000 });
  const { data: rows } = await db.from('extra_approvals').select('booking_id, request_id, status, note').eq('extra_id', ids.X).order('decided_at');
  expect(rows).toEqual([
    { booking_id: null, request_id: requestId, status: 'approved', note: null },
    { booking_id: b.data!.id, request_id: null, status: 'declined', note: 'E2E no early slot' },
  ]);
});

test('the staff editor warns about broken rules but still saves', async ({ page }) => {
  const b = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: `${E2E_BOOKING_PREFIX}RULES-ED-${RUN}`, status: 'draft', vehicle_id: vehicleId,
    pickup_at: `${d(80)}T12:00:00Z`, return_at: `${d(83)}T09:00:00Z`, customer_name: 'E2E-RULES', customer_phone: '+000000000',
  }).select('id').single();
  expect(b.error).toBeNull();
  bookings.push(b.data!.id);
  await page.goto(`/${LOCALE}/staff/bookings/${b.data!.id}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  const card = page.getByTestId('booking-extras');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  await openExtras(page, card);
  await card.getByTestId('bx-edit').locator('summary').click();
  await card.getByTestId('bx-adults').fill('1');
  // The editor lists only the booking's extras; others come from the picker.
  if (!(await card.getByTestId(`bx-extra-${ids.A}`).isVisible())) await card.getByTestId('bx-add-extra').selectOption(ids.A);
  await card.getByTestId(`bx-extra-${ids.A}`).fill('1');
  await expect(card.getByTestId('bx-rules-warning')).toContainText(`E2E-RULES-B-${RUN}`);
  await card.getByTestId('bx-save').click();
  await expect(card.getByTestId('bx-msg')).toHaveAttribute('data-kind', 'ok', { timeout: 20_000 });
  await expect(card.locator(`[data-testid="bx-line"][data-catalog="${ids.A}"]`)).toHaveCount(1);
});

/** Extras & packages is closed while payments are still being taken (Kevin 2026-12-29): open it. */
async function openExtras(page: import('@playwright/test').Page, card: import('@playwright/test').Locator) {
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 }).catch(() => {});
  await expect(async () => {
    if (await card.getAttribute('data-open') !== 'true') await card.getByTestId('bx-toggle').click();
    await expect(card).toHaveAttribute('data-open', 'true', { timeout: 1_000 });
  }).toPass({ timeout: 20_000 });
}
