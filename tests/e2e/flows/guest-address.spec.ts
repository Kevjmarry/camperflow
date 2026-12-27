import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { parsePhoton, parseAres, parseRpo, parseRpoList, parseAresList, countryFromPhone, cleanIco, cleanAddress, looksLikePostcode } from '../../../lib/address/lookup';

// Guest address (migration 218): the booking form asks every guest for an address. One search box
// (postcode or street → pick from the list; Photon via /api/widget/address) fills the fields; a
// company booking fills its name and registered address from the IČO (SK RPO / CZ ARES via
// /api/widget/company). Kept on the request with the request token (set_booking_request_address);
// on approval it goes to the booking's renter details and the client. The lookups are mocked in the
// browser (no calls to the free services from CI). Demo company only; "E2E-Address-" requests in 2097.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Address-${RUN} Tester`;
const TEST_INBOX = 'delivered@resend.dev';
const BASE = Date.UTC(2097, 2, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let termsId: string;
const bookingIds: string[] = [];
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean; widget_request_email: string | null; payments_enabled: boolean; payment_own_invoice: boolean } | null = null;

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids, payments_enabled, payment_own_invoice').eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled, widget_request_email: s!.widget_request_email, payments_enabled: s!.payments_enabled, payment_own_invoice: s!.payment_own_invoice };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  const { data: vans } = await vq;
  expect(vans?.length).toBe(1);
  vehicleId = vans![0].id;
  termsId = await demoTermsId(db);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Address-%');
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Address-%');
  for (const id of bookingIds) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('the parsers read Photon, RPO and ARES answers', async () => {
  const photon = { features: [
    { properties: { type: 'other', osm_value: 'postcode', name: '811 01', city: 'Bratislava', country: 'Slovensko', countrycode: 'SK' } },
    { properties: { type: 'house', street: 'Zámocká', housenumber: '7623/1A', postcode: '811 01', city: 'Bratislava', country: 'Slovensko', countrycode: 'SK' } },
    { properties: { type: 'house', housenumber: '123', locality: 'Kvetnica', postcode: '058 01', country: 'Slovensko', countrycode: 'SK' } },
  ] };
  expect(parsePhoton(photon).map(h => h.label)).toEqual([
    'Zámocká 7623/1A, 811 01 Bratislava, Slovensko', 'Kvetnica 123, 058 01 Kvetnica, Slovensko', '811 01 Bratislava, Slovensko',
  ]);
  expect(parsePhoton(photon, 'SK', true)[0].label).toBe('811 01 Bratislava, Slovensko');
  expect(looksLikePostcode('811 01')).toBe(true);
  expect(looksLikePostcode('Zámocká')).toBe(false);
  expect(parseRpo({ results: [{
    fullNames: [{ value: 'Old s.r.o.', validTo: '2010-01-01' }, { value: 'SLOVNAFT, a.s.' }],
    addresses: [{ street: 'Vlčie hrdlo', buildingNumber: '1', regNumber: 0, postalCodes: ['82412'], municipality: { value: 'Bratislava' }, country: { value: 'Slovenská republika' } }],
  }] }, '31322832')).toEqual({ name: 'SLOVNAFT, a.s.', ico: '31322832', dic: '', street: 'Vlčie hrdlo 1', postal_code: '824 12', city: 'Bratislava', country: 'Slovenská republika' });
  expect(parseAres({ obchodniJmeno: 'ČEZ, a. s.', dic: 'CZ45274649', sidlo: { nazevUlice: 'Duhová', cisloDomovni: 1444, cisloOrientacni: 2, psc: 14000, nazevObce: 'Praha', nazevStatu: 'Česká republika' } }, '45274649'))
    .toEqual({ name: 'ČEZ, a. s.', ico: '45274649', dic: 'CZ45274649', street: 'Duhová 1444/2', postal_code: '140 00', city: 'Praha', country: 'Česká republika' });
  expect(parseRpo({ results: [] }, '1')).toBeNull();
  expect(countryFromPhone('+421 900 123 456')).toBe('SK');
  expect(countryFromPhone('00420 777 000 000')).toBe('CZ');
  expect(cleanIco('313 228')).toBe('00313228');
  expect(cleanIco('abc')).toBeNull();
  expect(cleanAddress({ street: ' Hlavná 1 ', city: 'Košice' })).toEqual({ street: 'Hlavná 1', postal_code: '', city: 'Košice', country: '' });
  expect(cleanAddress({ street: 'Hlavná 1' })).toBeNull();
});

let rpcRequest: { id: string; token: string };

test('the address is kept only with the request token, street and town required', async () => {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: d(0), p_return_date: d(3),
    p_guest_name: GUEST, p_guest_email: inbox('rpc'), p_locale: 'en', p_estimated_total: 200, p_terms_document_id: termsId,
  });
  expect(error).toBeNull();
  rpcRequest = data as { id: string; token: string };
  const args = { p_request_id: rpcRequest.id, p_street: 'Hlavná 12', p_postal_code: '040 01', p_city: 'Košice', p_country: 'Slovensko' };
  expect((await anon.rpc('set_booking_request_address', { ...args, p_token: '00000000-0000-4000-8000-000000000000' })).data).toBe(false);
  expect((await anon.rpc('set_booking_request_address', { ...args, p_token: rpcRequest.token, p_city: '  ' })).data).toBe(false);
  const ok = await anon.rpc('set_booking_request_address', { ...args, p_token: rpcRequest.token, p_street: '  Hlavná 12 ' });
  expect(ok.error).toBeNull();
  expect(ok.data).toBe(true);
  const { data: row } = await db.from('booking_requests').select('guest_street, guest_postal_code, guest_city, guest_country').eq('id', rpcRequest.id).single();
  expect(row).toEqual({ guest_street: 'Hlavná 12', guest_postal_code: '040 01', guest_city: 'Košice', guest_country: 'Slovensko' });
  const peek = await anon.from('booking_requests').select('guest_street').eq('id', rpcRequest.id);
  expect(peek.data ?? []).toHaveLength(0);
});

test('widget: the address search fills the fields; a company fills from its IČO', async ({ page }) => {
  const asked: string[] = [];
  await page.route('**/api/widget/address?**', async (route) => {
    asked.push(new URL(route.request().url()).searchParams.get('q') ?? '');
    await route.fulfill({ json: { hits: [
      { street: '', postal_code: '811 01', city: 'Bratislava', country: 'Slovensko', countrycode: 'SK', label: '811 01 Bratislava, Slovensko' },
      { street: 'Zámocká 1', postal_code: '811 01', city: 'Bratislava', country: 'Slovensko', countrycode: 'SK', label: 'Zámocká 1, 811 01 Bratislava, Slovensko' },
    ] } });
  });
  const SLOVNAFT = { name: 'SLOVNAFT, a.s.', ico: '31322832', dic: '', street: 'Vlčie hrdlo 1', postal_code: '824 12', city: 'Bratislava', country: 'Slovenská republika' };
  await page.route('**/api/widget/company?**', async (route) => {
    const sp = new URL(route.request().url()).searchParams;
    // 2026-12-26: search by name gives a list to pick from.
    if (sp.get('q')) return route.fulfill({ json: { companies: /slovn/i.test(sp.get('q')!) ? [SLOVNAFT, { ...SLOVNAFT, name: 'SLOVNAFT TRADE s.r.o.', ico: '12345678', city: 'Žilina' }] : [] } });
    const ico = sp.get('ico');
    if (ico !== '31322832') return route.fulfill({ status: 404, json: { error: 'not_found' } });
    await route.fulfill({ json: { company: { name: 'SLOVNAFT, a.s.', ico: '31322832', dic: '', street: 'Vlčie hrdlo 1', postal_code: '824 12', city: 'Bratislava', country: 'Slovenská republika' } } });
  });

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 30_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(d(10));
  await page.locator('#wf-return').fill(d(24));
  await page.getByTestId('request-adults').fill('2');
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(inbox('ui'));
  await page.locator('#wf-phone').fill('+421 900 123 456');
  await page.getByTestId('terms-accept').check();
  await page.waitForTimeout(3500); // the API ignores forms sent within 3 seconds (bot check)

  // No address yet: the form says so.
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-error')).toContainText('address');

  // The phone's country is the suggested country.
  await expect(page.getByTestId('wf-address-country')).toHaveAttribute('placeholder', 'Slovakia');
  // Postcode first: pick the town; the street is next.
  await page.getByTestId('wf-address-search').fill('811 01');
  await expect(page.getByTestId('wf-address-hit')).toHaveCount(2);
  await page.getByTestId('wf-address-hit').first().click();
  await expect(page.getByTestId('wf-address-hit')).toHaveCount(0);
  await expect(page.getByTestId('wf-address-postal')).toHaveValue('811 01');
  await expect(page.getByTestId('wf-address-city')).toHaveValue('Bratislava');
  await expect(page.getByTestId('wf-address-street')).toBeFocused();
  // EpicVans 2026-12-25: postcode + town fill their row together (town ends where the street ends).
  const [st, pc, ct] = [await page.getByTestId('wf-address-street').boundingBox(), await page.getByTestId('wf-address-postal').boundingBox(), await page.getByTestId('wf-address-city').boundingBox()];
  expect(Math.abs(pc!.y - ct!.y)).toBeLessThan(2);
  expect(Math.abs((ct!.x + ct!.width) - (st!.x + st!.width))).toBeLessThan(3);
  // A full address from the list fills the street too.
  await page.getByTestId('wf-address-search').fill('Zámocká');
  await page.getByTestId('wf-address-hit').nth(1).click();
  await expect(page.getByTestId('wf-address-street')).toHaveValue('Zámocká 1');
  expect(asked).toContain('811 01');

  // Booking for a company (2026-12-26): no button. A full unknown IČO says so by itself; the name
  // finds the company in a list, and picking it fills the IČO and the address.
  await page.getByTestId('wf-for-company').check();
  await expect(page.getByTestId('wf-address')).toContainText('Company address');
  await expect(page.getByTestId('wf-company-find')).toHaveCount(0);
  await page.getByTestId('wf-company-ico').fill('99999999');
  await expect(page.getByTestId('wf-company-find-status')).toHaveAttribute('data-state', 'not_found');
  await page.getByTestId('wf-company-ico').fill('');
  await page.getByTestId('wf-company-name').fill('Slovn');
  await expect(page.getByTestId('wf-company-hit')).toHaveCount(2);
  await expect(page.getByTestId('wf-company-hit').first()).toContainText('31322832');
  await page.getByTestId('wf-company-hit').first().click();
  await expect(page.getByTestId('wf-company-hits')).toHaveCount(0);
  await expect(page.getByTestId('wf-company-find-status')).toHaveAttribute('data-state', 'found');
  await expect(page.getByTestId('wf-company-name')).toHaveValue('SLOVNAFT, a.s.');
  await expect(page.getByTestId('wf-company-ico')).toHaveValue('31322832');
  await expect(page.getByTestId('wf-address-street')).toHaveValue('Vlčie hrdlo 1');
  await expect(page.getByTestId('wf-address-postal')).toHaveValue('824 12');

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 15_000 });
  const { data } = await db.from('booking_requests')
    .select('guest_company, guest_street, guest_postal_code, guest_city, guest_country')
    .eq('company_id', DEMO_COMPANY_ID).eq('guest_email', inbox('ui')).single();
  expect(data).toEqual({
    guest_company: { name: 'SLOVNAFT, a.s.', ico: '31322832' },
    guest_street: 'Vlčie hrdlo 1', guest_postal_code: '824 12', guest_city: 'Bratislava', guest_country: 'Slovenská republika',
  });
});

test('staff see the address; approving puts it on the renter details and the client (and says why no payment request)', async ({ page }) => {
  // "We send our own invoices" on: approving creates no payment request, and the message says why.
  expect((await db.from('company_settings').update({ payments_enabled: true, payment_own_invoice: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${rpcRequest.id}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card.getByTestId('request-address')).toContainText('Hlavná 12, 040 01 Košice, Slovensko');

  await card.getByTestId('confirm-request').click();
  await expect(page.getByTestId('requests-flash')).toContainText('We send our own invoices', { timeout: 20_000 });
  const { data: decided } = await db.from('booking_requests').select('booking_id').eq('id', rpcRequest.id).eq('company_id', DEMO_COMPANY_ID).single();
  const body = { bookingId: decided!.booking_id as string };
  expect(body.bookingId).toBeTruthy();
  bookingIds.push(body.bookingId);
  const { count } = await db.from('booking_payments').select('id', { count: 'exact', head: true }).eq('booking_id', body.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(count).toBe(0);
  await db.from('bookings').update({ booking_number: `${E2E_BOOKING_PREFIX}AD-${RUN}` }).eq('id', body.bookingId).eq('company_id', DEMO_COMPANY_ID);

  const { data: renter } = await db.from('booking_renters')
    .select('renter_type, full_name, street, postal_code, city, country, email, submitted_at')
    .eq('booking_id', body.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(renter).toEqual({
    renter_type: 'individual', full_name: GUEST, street: 'Hlavná 12', postal_code: '040 01', city: 'Košice', country: 'Slovensko',
    email: inbox('rpc'), submitted_at: null,
  });
  const { data: b } = await db.from('bookings').select('customer_id').eq('id', body.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const { data: client } = await db.from('customers').select('street, postal_code, city, country').eq('id', b!.customer_id).eq('company_id', DEMO_COMPANY_ID).single();
  expect(client).toEqual({ street: 'Hlavná 12', postal_code: '040 01', city: 'Košice', country: 'Slovensko' });
});

test('staff New booking: the same address search, optional', async ({ page }) => {
  await page.route('**/api/widget/address?**', route => route.fulfill({ json: { hits: [
    { street: 'Hlavná 5', postal_code: '040 01', city: 'Košice', country: 'Slovensko', countrycode: 'SK', label: 'Hlavná 5, 040 01 Košice, Slovensko' },
  ] } }));
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  await page.goto(`/${LOCALE}/staff/bookings/new`);
  const block = page.getByTestId('new-booking-address');
  await expect(block).toBeVisible({ timeout: 60_000 });
  await expect(block).toContainText('(optional)');
  await page.getByTestId('new-booking-address-search').fill('Hlavná');
  await page.getByTestId('new-booking-address-hit').first().click();
  await expect(page.getByTestId('new-booking-address-street')).toHaveValue('Hlavná 5');
  await expect(page.getByTestId('new-booking-address-city')).toHaveValue('Košice');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('company search by name: SK keeps only current names with the words; CZ list parsed', () => {
  const sk = parseRpoList({ results: [
    { identifiers: [{ value: '31385940' }], fullNames: [{ value: 'SLOVNAFT SERVIS spol. s r.o', validTo: '2002-12-15' }, { value: 'SENES, spol. s r.o.' }], addresses: [{ street: 'Vlčie hrdlo', regNumber: 0, postalCodes: ['82410'], municipality: { value: 'Bratislava' } }] },
    { identifiers: [{ value: '31322832' }], fullNames: [{ value: 'SLOVNAFT, a.s.' }], addresses: [{ street: 'Vlčie hrdlo', buildingNumber: '1', postalCodes: ['82412'], municipality: { value: 'Bratislava' } }] },
  ] }, 'slovnaft');
  expect(sk.map((h) => h.ico)).toEqual(['31322832']); // the old name only: left out
  expect(sk[0]).toMatchObject({ name: 'SLOVNAFT, a.s.', street: 'Vlčie hrdlo 1', postal_code: '824 12', city: 'Bratislava' });
  const cz = parseAresList({ ekonomickeSubjekty: [{ ico: '00177041', obchodniJmeno: 'Škoda Auto a.s.', dic: 'CZ00177041', sidlo: { nazevUlice: 'tř. Václava Klementa', cisloDomovni: 869, psc: 29301, nazevObce: 'Mladá Boleslav', nazevStatu: 'Česká republika' } }] });
  expect(cz[0]).toMatchObject({ ico: '00177041', name: 'Škoda Auto a.s.', dic: 'CZ00177041', postal_code: '293 01', city: 'Mladá Boleslav' });
});
