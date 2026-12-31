import { test, expect } from '@playwright/test';
import { type SupabaseClient } from '@supabase/supabase-js';
import { deflateSync } from 'node:zlib';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Full journey across the 2026-12-22 features, as one guest and one manager would live it:
//  1. The manager edits the whole "request received" and "approved" e-mails (211).
//  2. A package has a photo gallery (212).
//  3. The manager makes a personal short-stay link for 2 nights below a 5-night minimum, at a
//     higher price (213).
//  4. The guest opens the link, sees "Personal offer", opens the package's photos, picks the
//     package and sends the request from the widget.
//  5. Requests shows it as a personal-link request, priced with the link; the manager approves it
//     and the booking keeps that price. The link is closed.
//  6. The e-mail preview for both e-mails shows the manager's text (the same render as the sent mail;
//     previews send nothing: EMAIL_DRY_RUN on Vercel previews).
// Demo companies only. Everything is named "E2E-JOURNEY-…" and deleted; settings put back.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-JOURNEY-${RUN} Tester`; // first name + surname (216)
const PRICE = 777;
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const plus = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let vehicleId = '';
let from = '';
let windowDays = 530; // the widget's booking window (176): later days show as taken
let pkg = '';
let part = '';
let linkPath = '';
let requestId = '';
let bookingId = '';
let original: Record<string, unknown> | null = null;
let baseRate: { id: string; min_nights: number | null; seeded: boolean } | null = null;
let messages: Record<string, unknown>[] = [];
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
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.from(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_show_prices, widget_vehicle_ids, widget_booking_months').eq('id', DEMO_COMPANY_ID).single();
  windowDays = Number(s!.widget_booking_months ?? 18) * 30 - 10;
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_show_prices: s!.widget_show_prices };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  vehicleId = (await q).data![0].id as string;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_show_prices: true })
    .eq('id', DEMO_COMPANY_ID)).error).toBeNull();

  // A 5-night minimum on the van's base price for the run.
  const { data: rate } = await db.from('vehicle_rates').select('id, min_nights').eq('company_id', DEMO_COMPANY_ID)
    .eq('vehicle_id', vehicleId).is('season_id', null).limit(1).maybeSingle();
  if (rate) {
    baseRate = { id: rate.id as string, min_nights: (rate.min_nights as number | null) ?? null, seeded: false };
    await db.from('vehicle_rates').update({ min_nights: 5 }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  } else {
    const r = await db.from('vehicle_rates').insert({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, season_id: null, price: 100, min_nights: 5 }).select('id').single();
    baseRate = { id: r.data!.id as string, min_nights: null, seeded: true };
  }

  // The two e-mails as they are now (put back afterwards).
  const { data: gm } = await db.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID)
    .in('message_key', ['request_received', 'request_approved']);
  messages = (gm ?? []) as Record<string, unknown>[];

  // A package with a gallery and one part.
  const x = await db.from('extras').insert({ company_id: DEMO_COMPANY_ID, item_type: 'counted', name_i18n: { en: `E2E-JOURNEY-part-${RUN}` }, on_checklist: false }).select('id').single();
  expect(x.error).toBeNull();
  part = x.data!.id as string;
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `E2E-JOURNEY-pkg-${RUN}` }, calc: 'per_booking', amount: 50, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id as string;
  expect((await db.from('booking_package_items').insert({ company_id: DEMO_COMPANY_ID, package_id: pkg, catalog_extra_id: part, quantity: 1, optional: false })).error).toBeNull();
  for (const n of ['a', 'b']) {
    const path = `${DEMO_COMPANY_ID}/e2e-journey-${n}-${RUN}.png`;
    expect((await db.storage.from('extra-photos').upload(path, png(), { contentType: 'image/png' })).error).toBeNull();
    photos.push(path);
  }
  expect((await db.from('booking_charges').update({ gallery: [{ path: photos[0], caption_i18n: { en: `Evening ${RUN}` } }, { path: photos[1] }] })
    .eq('company_id', DEMO_COMPANY_ID).eq('id', pkg)).error).toBeNull();

  // Dates where 2 nights are below the minimum, priced, and free.
  const { data: raw } = await db.rpc('get_widget_pricing', { p_company_id: DEMO_COMPANY_ID });
  const pricing = raw as PricingData;
  // Inside the booking window (176): days after it show as taken and the request can't be sent.
  const offset = Math.max(30, windowDays - 260) + (Math.floor(Date.now() / 60_000) % 60);
  // Skip days the van is already booked (a day either side for turnaround): the busy demo company
  // can have a booking there, and then the widget shows the dates as taken.
  const { data: busy } = await db.from('bookings').select('pickup_at, return_at').eq('company_id', DEMO_COMPANY_ID)
    .eq('vehicle_id', vehicleId).neq('status', 'cancelled').gte('return_at', new Date().toISOString());
  // The widget also treats blocked days and dates held by other requests as taken.
  const { data: blocks } = await db.from('vehicle_blocks').select('start_at, end_at').eq('company_id', DEMO_COMPANY_ID)
    .eq('vehicle_id', vehicleId).gte('end_at', new Date().toISOString());
  const { data: opts } = await db.rpc('get_widget_request_options', { p_company_id: DEMO_COMPANY_ID });
  const held = (((opts as { held?: { vehicle_id: string; pickup_date: string; return_date: string }[] } | null)?.held) ?? [])
    .filter((h) => h.vehicle_id === vehicleId);
  const spans = [
    ...(busy ?? []).map((x) => [String(x.pickup_at), String(x.return_at)]),
    ...(blocks ?? []).map((x) => [String(x.start_at), String(x.end_at)]),
    ...held.map((h) => [h.pickup_date, h.return_date]),
  ];
  const taken = (a: string, b: string) => spans.some(([s, e]) => s.slice(0, 10) <= plus(b, 1) && e.slice(0, 10) >= plus(a, -1));
  for (let day = offset; day + 6 < windowDays && !from; day += 3) {
    if (taken(ahead(day), ahead(day + 6))) continue;
    const short = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 2) });
    const long = quote(pricing, { vehicleId, pickupDate: ahead(day), returnDate: ahead(day + 6) });
    if (!short.ok && short.reason === 'min_stay' && long.ok) from = ahead(day);
  }
  expect(from, 'a date with a minimum stay above 2 nights').toBeTruthy();
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('stay_offers').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-JOURNEY-%');
  if (bookingId) await db.from('bookings').delete().eq('id', bookingId).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-JOURNEY-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+journey-${RUN}%`);
  if (pkg) {
    await db.from('booking_package_items').delete().eq('company_id', DEMO_COMPANY_ID).eq('package_id', pkg);
    await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', pkg);
  }
  if (part) await db.from('extras').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', part);
  if (photos.length) await db.storage.from('extra-photos').remove(photos);
  // E-mails back as they were.
  await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).in('message_key', ['request_received', 'request_approved']);
  if (messages.length) await db.from('guest_message_settings').insert(messages);
  if (baseRate?.seeded) await db.from('vehicle_rates').delete().eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  else if (baseRate) await db.from('vehicle_rates').update({ min_nights: baseRate.min_nights }).eq('id', baseRate.id).eq('company_id', DEMO_COMPANY_ID);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch { /* storage blocked */ } });
});

test('1. the manager rewrites the "request received" and "approved" e-mails', async () => {
  for (const [key, body] of [
    ['request_received', `Thanks {customer_name}! Journey ${RUN}.\n\n[[details]]\n\n[[hold]]\n\n[[terms]]`],
    ['request_approved', `Great news {customer_name}! Journey ${RUN}.\n\n[[details]]\n\n[[note]]\n\n[[checkin]]`],
  ] as const) {
    const up = await db.from('guest_message_settings').upsert(
      { company_id: DEMO_COMPANY_ID, message_key: key, subject_en: `Journey ${RUN} – {company_name}`, body_en: body },
      { onConflict: 'company_id,message_key' });
    expect(up.error).toBeNull();
  }
});

test('2–3. the manager makes a personal link: 2 nights, below the minimum, higher price', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/requests`);
  const box = page.getByTestId('stay-links');
  await box.getByTestId('stay-new').click({ timeout: 60_000 });
  await box.getByTestId('stay-vehicle').selectOption(vehicleId);
  await box.getByTestId('stay-pickup').fill(from);
  await box.getByTestId('stay-return').fill(plus(from, 2));
  await expect(box.getByTestId('stay-normal')).toBeVisible();
  await box.getByTestId('stay-price').fill(String(PRICE));
  await box.getByTestId('stay-guest').fill(GUEST);
  await box.getByTestId('stay-create').click();
  const url = new URL(await box.getByTestId('stay-made-url').inputValue({ timeout: 20_000 }));
  linkPath = `${url.pathname}${url.search}`;
});

test('4. the guest opens the link, looks at the package photos, picks it and sends the request', async ({ page }) => {
  await page.goto(linkPath);
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('stay-offer')).toContainText('2 nights at');
  await page.getByTestId('request-adults').fill('2');
  // The package's gallery opens inside the step and doesn't pick the package.
  await page.getByTestId(`package-included-${pkg}`).click();
  await expect(page.getByTestId(`package-gallery-${pkg}-photo`)).toHaveCount(2);
  await expect(page.getByTestId(`package-gallery-${pkg}-caption`)).toHaveText(`Evening ${RUN}`);
  await expect(page.getByTestId(`package-${pkg}`)).not.toBeChecked();
  await page.getByTestId(`package-${pkg}`).check();
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(`delivered+journey-${RUN}@resend.dev`);
  await page.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  const terms = page.getByTestId('terms-accept');
  if (await terms.count()) await terms.check();
  await page.waitForTimeout(3500); // the API ignores forms sent within 3 seconds (bot check)
  const sent = page.waitForResponse((r) => /\/api\/widget\/request$/.test(r.url()) && r.request().method() === 'POST');
  await page.getByTestId('request-submit').click();
  const reply = await (await sent).json() as { requestId?: string; estimatedTotal?: number };
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 30_000 });
  requestId = reply.requestId!;
  expect(Number(reply.estimatedTotal)).toBeGreaterThanOrEqual(2 * PRICE + 50);
  const { data: link } = await db.from('stay_offers').select('used_at, request_id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST).single();
  expect(link!.request_id).toBe(requestId);
  expect(link!.used_at).not.toBeNull();
});

test('5. Requests shows the personal link and its price; approving keeps that price', async ({ page }) => {
  const { data: req } = await db.from('booking_requests').select('estimated_total, package_id').eq('id', requestId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(req!.package_id).toBe(pkg);
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${requestId}`);
  await expect(card).toBeVisible({ timeout: 60_000 });
  await expect(card.getByTestId('request-stay')).toContainText('per night (set on the link)');
  // The suggested price is the link's price (not blocked by the minimum, not the season price).
  await card.getByTestId('request-change').click(); // Usability PR 4: the price opens under "Change"
  await expect(card.getByTestId('confirm-price')).toHaveValue(Number(req!.estimated_total).toFixed(2));
  await card.getByTestId('confirm-request').click();
  const dialog = page.getByRole('dialog');
  if (await dialog.count()) {
    const ok = dialog.getByRole('button').last();
    if (await ok.isVisible().catch(() => false)) await ok.click();
  }
  await expect.poll(async () => (await db.from('booking_requests').select('status, booking_id').eq('id', requestId).single()).data?.status,
    { timeout: 30_000 }).toBe('confirmed');
  const { data: done } = await db.from('booking_requests').select('booking_id, final_price').eq('id', requestId).single();
  bookingId = done!.booking_id as string;
  expect(Number(done!.final_price)).toBeCloseTo(Number(req!.estimated_total), 2);
});

test('6. both e-mails use the manager\'s text', async ({ page }) => {
  for (const key of ['request_received', 'request_approved']) {
    const p = await (await page.request.get(`/api/staff/guest-messages/preview?key=${key}&locale=en`)).json() as { subject?: string; text?: string };
    expect(p.subject, key).toContain(`Journey ${RUN}`);
    expect(p.text, key).toContain(`Journey ${RUN}.`);
    expect(p.text, key).not.toMatch(/\[\[|\{[a-z_]+\}/); // every placeholder and locked line filled
  }
});
