import { test, expect, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_DEMO_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';

// Full-app audit 2026-12-27, widget side: what a broken page, a bot or a curious visitor can send
// straight to /api/widget/request, and how the widget behaves when the server says no.
//  - Bad input (dates, van, guests, sizes, e-mail, phone, JSON) gets a 4xx with an error code and
//    stores nothing. Impossible calendar days ("30 February") are a 400, not a server error.
//  - A double tap sends two identical requests at the same moment: exactly one is stored; quantities
//    below 1 or above 99 and made-up codes are dropped, never stored.
//  - Another guest's overlapping request for the same van is refused (dates_taken).
//  - The widget loads in all 5 languages without script errors; a made-up company id doesn't crash.
//  - When the server refuses or the network drops, the form shows a clear message and stays usable.
// Demo companies only. Requests are named "E2E-AUDIT-W-…" with dates in 2099 and deleted afterwards;
// the widget settings are put back exactly as they were. Notification e-mails go to Resend's test inbox.

test.describe.configure({ mode: 'serial' });

const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const NAME = `E2E-AUDIT-W-${RUN}`;
const TEST_INBOX = 'delivered@resend.dev';
const mail = (tag: string) => `delivered+audit-${RUN}-${tag}@resend.dev`;
const LOCALES = ['en', 'sk', 'cs', 'pl', 'de'] as const;
type Locale = (typeof LOCALES)[number];
type Messages = { widget: { request: { ctaButton: string; errors: Record<string, string> }; enquiry: { errorGeneric: string; errorNetwork: string } } };
const MSG = Object.fromEntries(LOCALES.map((l) => [l, JSON.parse(readFileSync(`messages/${l}.json`, 'utf8')) as Messages])) as Record<Locale, Messages>;
const OTHER_DEMO_ID = DEMO_COMPANY_ID === ALPINE_DEMO_ID ? ALPINE_B_DEMO_ID : ALPINE_DEMO_ID;
const DAY = 86_400_000;
// Per-run dates in 2099, so a crashed run's leftovers never collide with this one or other specs (2097/2098).
const BASE = Date.UTC(2099, 0, 1) + (Math.floor(Date.now() / 60_000) % 200) * DAY;
const d = (offset: number) => new Date(BASE + offset * DAY).toISOString().slice(0, 10);
const BROWSER_NOISE = /due to access control checks|_rsc=|Load failed|cancelled|Failed to load resource/i;

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let seats: number | null = null;
let termsId = '';
let sitesOn = false;
let otherVehicleId: string | null = null;
let original: Record<string, unknown> | null = null;

async function cleanup() {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-AUDIT-W-%');
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_request_email: s!.widget_request_email };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id, seats').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  const { data: vans } = await q;
  expect(vans?.length, 'the demo widget needs a vehicle').toBe(1);
  vehicleId = vans![0].id as string;
  seats = (vans![0].seats as number | null) ?? null;
  termsId = await demoTermsId(db);
  // Another company's van id, as any visitor of that company's widget could see it.
  otherVehicleId = ((await anon.from('vehicles').select('id').eq('company_id', OTHER_DEMO_ID).limit(1)).data?.[0]?.id as string | undefined) ?? null;
  sitesOn = (await anon.rpc('get_widget_locations', { p_company_id: DEMO_COMPANY_ID })).data != null;
  await cleanup();
  const on = await db.from('company_settings')
    .update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX }).eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();
});

test.afterAll(async () => {
  if (!db) return;
  await cleanup();
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

const form = (more: Record<string, unknown> = {}) => ({
  companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: d(10), returnDate: d(24), // 14 nights: above any demo minimum stay
  firstName: NAME, lastName: 'Tester', email: mail('x'), phone: '+421900123456', message: '', locale: 'en',
  extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
  termsDocumentId: termsId, discountCode: null, voucherCode: null, attribution: null, ...more,
});

const stored = async () =>
  (await db.from('booking_requests').select('id', { count: 'exact', head: true }).eq('company_id', DEMO_COMPANY_ID).like('guest_email', `%audit-${RUN}-%`)).count ?? 0;

test('bad requests get a 4xx with an error code and nothing is stored', async ({ request }) => {
  type Case = { name: string; body: unknown; status: number; error: string; db?: boolean };
  const cases: Case[] = [
    { name: 'not JSON', body: '{"companyId": nope', status: 400, error: 'invalid_input' },
    { name: 'company id not a uuid', body: form({ companyId: 'alpine' }), status: 400, error: 'invalid_input' },
    { name: 'company that does not exist', body: form({ companyId: '00000000-0000-4000-8000-0000000000aa' }), status: 403, error: 'disabled' },
    { name: 'vehicle id not a uuid', body: form({ vehicleId: '1 OR 1=1' }), status: 400, error: 'invalid_input' },
    { name: 'return before pickup', body: form({ pickupDate: d(20), returnDate: d(15) }), status: 400, error: 'invalid_dates' },
    { name: 'dates not dates', body: form({ pickupDate: 'tomorrow', returnDate: 'next week' }), status: 400, error: 'invalid_dates' },
    { name: 'pickup in the past', body: form({ pickupDate: '2020-01-10', returnDate: '2020-01-24' }), status: 400, error: 'invalid_dates', db: true },
    { name: 'more than a year long', body: form({ pickupDate: d(0), returnDate: d(400) }), status: 400, error: 'invalid_dates', db: true },
    { name: 'unknown vehicle', body: form({ vehicleId: '00000000-0000-4000-8000-0000000000bb' }), status: 400, error: 'unknown_vehicle', db: true },
    { name: 'no adults', body: form({ adults: 0 }), status: 400, error: 'invalid_input' },
    { name: 'half an adult', body: form({ adults: 1.5 }), status: 400, error: 'invalid_input' },
    { name: 'negative children', body: form({ children: -1 }), status: 400, error: 'invalid_input' },
    { name: 'no phone', body: form({ phone: '' }), status: 400, error: 'invalid_phone' },
    { name: 'phone without country code', body: form({ phone: '0900 123' }), status: 400, error: 'invalid_phone' },
    { name: 'no name', body: form({ firstName: '', lastName: '', name: '' }), status: 400, error: 'invalid_input' },
    { name: 'invalid e-mail', body: form({ email: 'not-an-email' }), status: 400, error: 'invalid_input' },
    { name: 'e-mail with spaces', body: form({ email: 'a b@example.com' }), status: 400, error: 'invalid_input' },
    { name: 'oversized name', body: form({ firstName: '', lastName: '', name: `${NAME} ${'x'.repeat(300)}` }), status: 400, error: 'invalid_input', db: true },
    { name: 'oversized e-mail', body: form({ email: `${'a'.repeat(250)}@resend.dev` }), status: 400, error: 'invalid_input', db: true },
    { name: 'oversized message', body: form({ message: 'm'.repeat(2001) }), status: 400, error: 'invalid_input', db: true },
    { name: 'package id not a uuid', body: form({ packageId: 'vip' }), status: 400, error: 'invalid_input' },
    { name: 'no T&C accepted', body: form({ termsDocumentId: null }), status: 400, error: 'terms_required', db: true },
  ];
  if (seats) cases.push({ name: `more guests than the ${seats} seats`, body: form({ adults: seats, children: 1 }), status: 400, error: 'too_many_guests', db: true });
  if (otherVehicleId) cases.push({ name: 'the other demo company\'s van', body: form({ vehicleId: otherVehicleId }), status: 400, error: 'unknown_vehicle', db: true });

  const wrong: string[] = [];
  for (const c of cases) {
    // With 2+ pickup sites the site check answers first (location_invalid): still a refusal.
    const allowed = c.db && sitesOn ? [c.error, 'location_invalid'] : [c.error];
    const res = await request.post('/api/widget/request', {
      ...(typeof c.body === 'string' ? { data: Buffer.from(c.body), headers: { 'content-type': 'application/json' } } : { data: c.body }),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: string };
    if (res.status() >= 500 || res.status() < 400 || !allowed.includes(json.error ?? '')) wrong.push(`${c.name}: ${res.status()} ${JSON.stringify(json)}`);
    else if (!(c.db && sitesOn)) expect(res.status(), c.name).toBe(c.status);
  }
  expect(wrong, wrong.join('\n')).toEqual([]);
  expect(await stored()).toBe(0);
});

test('impossible calendar days (30 February, month 13) are a 400, not a server error', async ({ request }) => {
  for (const [pickupDate, returnDate] of [[d(10).slice(0, 4) + '-02-30', d(10).slice(0, 4) + '-03-05'], [d(10).slice(0, 4) + '-13-01', d(10).slice(0, 4) + '-13-05']]) {
    const res = await request.post('/api/widget/request', { data: form({ pickupDate, returnDate, email: mail('cal') }) });
    expect(res.status(), `${pickupDate} → ${await res.text()}`).toBe(400);
    expect(((await res.json()) as { error?: string }).error).toBe('invalid_dates');
  }
  expect(await stored()).toBe(0);
});

test('a double tap: two identical requests at the same moment store exactly one; odd quantities and made-up codes are dropped', async ({ request }) => {
  test.skip(sitesOn, 'the demo company has pickup sites: covered in locations.spec.ts');
  const body = form({
    email: mail('double'), pickupDate: d(30), returnDate: d(44),
    extras: { 'e2e-negative': -3, 'e2e-zero': 0, 'e2e-huge': 1000, 'e2e-nan': 'lots' },
    discountCode: 'E2E-NO-SUCH-CODE', voucherCode: 'FFFF-0000',
  });
  const [r1, r2] = await Promise.all([1, 2].map(() => request.post('/api/widget/request', { data: body })));
  const statuses = [r1.status(), r2.status()].sort();
  expect(statuses, `${await r1.text()} | ${await r2.text()}`).toEqual([200, 409]);
  const refused = (await (r1.status() === 409 ? r1 : r2).json()) as { error?: string };
  expect(refused.error).toBe('dates_taken');

  const { data: rows, error } = await db.from('booking_requests').select('status, pickup_date, return_date, extras, discount_id, voucher_id')
    .eq('company_id', DEMO_COMPANY_ID).eq('guest_email', mail('double'));
  expect(error).toBeNull();
  expect(rows).toHaveLength(1);
  expect(rows![0]).toMatchObject({ status: 'pending', pickup_date: d(30), return_date: d(44), voucher_id: null });
  expect(rows![0].extras).toEqual({});
  // Only an automatic company discount may be attached, never one that needs a code.
  if (rows![0].discount_id) {
    const { data: disc } = await db.from('discounts').select('code').eq('id', rows![0].discount_id).single();
    expect(disc?.code ?? null).toBeNull();
  }
});

test('another guest\'s request overlapping those days for the same van is refused; nothing is stored', async ({ request }) => {
  test.skip(sitesOn, 'the demo company has pickup sites: covered in locations.spec.ts');
  // Each stay meets the 4-night minimum, so 'dates_taken' is the only reason left to refuse it.
  for (const [from, to] of [[d(26), d(31)], [d(43), d(47)], [d(32), d(37)], [d(25), d(50)]]) {
    const res = await request.post('/api/widget/request', { data: form({ email: mail('overlap'), pickupDate: from, returnDate: to }) });
    expect(res.status(), `${from} → ${to}`).toBe(409);
    expect(((await res.json()) as { error?: string }).error).toBe('dates_taken');
  }
  expect((await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_email', mail('overlap'))).data ?? []).toHaveLength(0);
});

test('the widget loads in all 5 languages with no script or server error', async ({ page, baseURL }) => {
  test.setTimeout(5 * 60_000);
  const problems: string[] = [];
  page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) problems.push(`js: ${e.message}`); });
  page.on('console', (m) => { if (m.type() === 'error' && !BROWSER_NOISE.test(m.text())) problems.push(`console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => {
    if (r.status() >= 500 && (r.url().startsWith(baseURL ?? '') || /supabase\.co\//.test(r.url()))) problems.push(`${r.status()} ${r.url()}`);
  });
  for (const locale of LOCALES) {
    const before = problems.length;
    await page.goto(`/${locale}/widget/${DEMO_COMPANY_ID}`, { timeout: 60_000 });
    await expect(page.getByRole('button', { name: MSG[locale].widget.request.ctaButton }).first(), locale).toBeVisible({ timeout: 60_000 });
    await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
    if (problems.length > before) problems.splice(before, 0, `in ${locale}:`);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

test('a made-up or malformed company id in the widget address shows no crash and no server error', async ({ page, baseURL }) => {
  const problems: string[] = [];
  page.on('pageerror', (e) => { if (!BROWSER_NOISE.test(e.message)) problems.push(`js: ${e.message}`); });
  page.on('response', (r) => { if (r.status() >= 500 && r.url().startsWith(baseURL ?? '')) problems.push(`${r.status()} ${r.url()}`); });
  for (const id of ['00000000-0000-4000-8000-0000000000cc', 'not-a-company', `${DEMO_COMPANY_ID}'--`]) {
    const res = await page.goto(`/en/widget/${encodeURIComponent(id)}`, { timeout: 60_000 });
    expect(res?.status() ?? 0, id).toBeLessThan(500);
    await expect(page.locator('body')).not.toContainText(/Application error|Unhandled Runtime Error|Internal Server Error/i);
    await expect(page.getByTestId('request-form')).toHaveCount(0);
  }
  expect(problems, problems.join('\n')).toEqual([]);
});

async function fillRequestForm(page: Page) {
  await page.goto(`/en/widget/${DEMO_COMPANY_ID}`, { timeout: 60_000 });
  await page.getByRole('button', { name: MSG.en.widget.request.ctaButton }).first().click({ timeout: 60_000 });
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(60));
  await page.locator('#wf-return').fill(d(74));
  await page.getByTestId('request-adults').fill('2');
  await page.locator('#wf-name').fill(NAME);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(mail('ui'));
  await page.locator('#wf-phone').fill('+421 900 123 456');
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  const terms = page.getByTestId('terms-accept');
  if (await terms.count()) await terms.check();
}

test('when the server refuses or the network drops, the form says so and can be sent again', async ({ page }) => {
  test.skip(sitesOn, 'the demo company has pickup sites: the form needs them first');
  // Answers are faked in the browser: nothing reaches the server, nothing is stored.
  const answers: (null | { status: number; body: unknown })[] = [
    { status: 429, body: { error: 'rate_limited' } },
    { status: 500, body: { error: 'server_error' } },
    { status: 502, body: '<html>Bad gateway</html>' },
    null, // network drops
  ];
  let i = 0;
  await page.route('**/api/widget/request', async (route) => {
    const a = answers[Math.min(i++, answers.length - 1)];
    if (!a) return route.abort('internetdisconnected');
    return route.fulfill({ status: a.status, contentType: typeof a.body === 'string' ? 'text/html' : 'application/json', body: typeof a.body === 'string' ? a.body : JSON.stringify(a.body) });
  });
  await fillRequestForm(page);
  const submit = page.getByTestId('request-submit');
  const error = page.getByTestId('request-error');
  const expected = [MSG.en.widget.request.errors.rate_limited, MSG.en.widget.enquiry.errorGeneric, MSG.en.widget.enquiry.errorGeneric, MSG.en.widget.enquiry.errorNetwork];
  for (const text of expected) {
    await expect(submit).toBeEnabled({ timeout: 30_000 });
    await submit.click();
    await expect(error).toHaveText(text, { timeout: 30_000 });
    await expect(page.getByTestId('request-success')).toHaveCount(0);
    await expect(page.getByTestId('request-form')).toBeVisible();
  }
  await expect(page.locator('#wf-email')).toHaveValue(mail('ui')); // what the guest typed is kept
  expect(i).toBe(4);
  expect((await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_email', mail('ui'))).data ?? []).toHaveLength(0);
});
