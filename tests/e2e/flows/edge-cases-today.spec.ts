import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { demoTermsId } from '../fixtures/terms';
import { renderBody, renderSubject, fillPlaceholders } from '../../../lib/guestMessages/templates';

// Abuse and edge cases for the 2026-12-22 features (Kevin: "go above and beyond").
//  Short-stay links (213): expired / cancelled / other company's links show nothing; a link used for
//  other dates is not applied and stays open; a forged request token can't close a link; two requests
//  through one link at once close it only once.
//  Galleries (212): code in a caption shows as plain text (nothing runs); emoji and exactly 120
//  characters are kept, 121 refused; with 8 photos the "Add photos" button goes.
//  E-mail templates (211): code, emoji and odd characters in the text come out as typed (e-mails are
//  plain text), unknown {words} are left as typed, a 2000-character body is the limit.
// Demo companies only. Everything is named "E2E-EDGE-…" and deleted afterwards.

test.describe.configure({ mode: 'serial' });

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const NAME = `E2E-EDGE-${RUN}`;
const XSS = `<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>`;
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId = '';
let pkg = '';
let original: Record<string, unknown> | null = null;
const offerIds: string[] = [];

async function offer(more: Record<string, unknown>, day: number) {
  const r = await db.from('stay_offers').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, pickup_date: ahead(day), return_date: ahead(day + 2), guest_name: NAME, ...more,
  }).select('id, token').single();
  expect(r.error).toBeNull();
  offerIds.push(r.data!.id as string);
  return r.data as { id: string; token: string };
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s } = await db.from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  original = { widget_public_enabled: s!.widget_public_enabled, booking_requests_enabled: s!.booking_requests_enabled };
  const listed = (s!.widget_vehicle_ids ?? []) as string[];
  let q = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).eq('lifecycle_status', 'active').order('name').limit(1);
  if (listed.length) q = q.in('id', listed);
  vehicleId = (await q).data![0].id as string;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const p = await db.from('booking_charges').insert({
    company_id: DEMO_COMPANY_ID, kind: 'package', name_i18n: { en: `${NAME}-pkg` }, calc: 'per_booking', amount: 10, active: true,
  }).select('id').single();
  expect(p.error).toBeNull();
  pkg = p.data!.id as string;
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('stay_offers').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-EDGE-%');
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-EDGE-%');
  if (pkg) await db.from('booking_charges').delete().eq('company_id', DEMO_COMPANY_ID).eq('id', pkg);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('links: expired, cancelled and unknown links show nothing; another company id does not open them', async ({ page }) => {
  const day = 500 + (Math.floor(Date.now() / 60_000) % 60);
  const expired = await offer({ created_at: new Date(Date.now() - 10 * 86_400_000).toISOString(), expires_at: new Date(Date.now() - 86_400_000).toISOString() }, day);
  const cancelled = await offer({ cancelled_at: new Date().toISOString() }, day + 4);
  const open = await offer({}, day + 8);
  const get = (company: string, token: string) => anon.rpc('get_stay_offer', { p_company_id: company, p_token: token });
  expect((await get(DEMO_COMPANY_ID, expired.token)).data).toBeNull();
  expect((await get(DEMO_COMPANY_ID, cancelled.token)).data).toBeNull();
  expect((await get(DEMO_COMPANY_ID, open.token)).data).not.toBeNull();
  expect((await get('00000000-0000-4000-8000-000000000000', open.token)).data).toBeNull();
  // A link longer than 90 days is refused.
  const long = await db.from('stay_offers').insert({
    company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, pickup_date: ahead(day), return_date: ahead(day + 2), guest_name: NAME,
    expires_at: new Date(Date.now() + 120 * 86_400_000).toISOString(),
  });
  expect(long.error).not.toBeNull();
  // The widget with an expired link: the normal widget, no offer line.
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}?stay=${expired.token}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('stay-offer')).toHaveCount(0);
});

test('links: used for other dates the link is not applied and stays open; a forged token cannot close it', async ({ page }) => {
  const day = 600 + (Math.floor(Date.now() / 60_000) % 60);
  const o = await offer({ unit_price: 1 }, day);
  const termsDocumentId = await demoTermsId(db);
  const res = await page.request.post('/api/widget/request', {
    data: {
      companyId: DEMO_COMPANY_ID, vehicleId, pickupDate: ahead(day + 20), returnDate: ahead(day + 30),
      name: `${NAME}-other`, email: `delivered+edge-${RUN}@resend.dev`, phone: '+421900123456', message: '', locale: LOCALE,
      extras: {}, packageId: null, adults: 2, children: 0, packageSkip: [], website: '', startedAt: Date.now() - 10_000,
      termsDocumentId, rebookCode: null, discountCode: null, attribution: null, stayToken: o.token,
    },
  });
  expect(res.status(), await res.text()).toBe(200);
  const { requestId, estimatedTotal } = (await res.json()) as { requestId: string; estimatedTotal: number | null };
  if (estimatedTotal != null) expect(Number(estimatedTotal)).toBeGreaterThan(10); // not 10 nights at €1
  const still = await db.from('stay_offers').select('used_at').eq('id', o.id).single();
  expect(still.data!.used_at).toBeNull();
  // A forged request token can't close the link (the request's own token is checked).
  const forged = await anon.rpc('use_stay_offer', { p_request_id: requestId, p_token: '00000000-0000-4000-8000-000000000000', p_stay_token: o.token });
  expect((forged.data as { ok: boolean }).ok).toBe(false);
  // Nor can the real request, because its dates differ from the link's.
  const { data: req } = await db.from('booking_requests').select('notify_token').eq('id', requestId).single();
  const wrong = await anon.rpc('use_stay_offer', { p_request_id: requestId, p_token: req!.notify_token, p_stay_token: o.token });
  expect((wrong.data as { ok: boolean }).ok).toBe(false);
  expect((await db.from('stay_offers').select('used_at').eq('id', o.id).single()).data!.used_at).toBeNull();
});

test('links: two requests through one link at the same moment close it once', async () => {
  const day = 700 + (Math.floor(Date.now() / 60_000) % 60);
  const o = await offer({}, day);
  // Two pending requests for the link's van and dates can't both exist (dates are held), so the
  // race is on closing: two calls at once for the same request, one wins.
  const sub = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: ahead(day), p_return_date: ahead(day + 2),
    p_guest_name: `${NAME}-race`, p_guest_email: `delivered+edge-race-${RUN}@resend.dev`, p_guest_phone: null, p_message: null,
    p_locale: 'en', p_extras: {}, p_package_id: null, p_estimated_total: null, p_source: 'e2e', p_terms_document_id: await demoTermsId(db),
    p_ip: null, p_user_agent: null, p_adults: 2, p_children: 0, p_package_skip: [],
  });
  expect(sub.error).toBeNull();
  const r = sub.data as { ok: boolean; id: string; token: string };
  expect(r.ok).toBe(true);
  const both = await Promise.all([1, 2].map(() => anon.rpc('use_stay_offer', { p_request_id: r.id, p_token: r.token, p_stay_token: o.token })));
  expect(both.map((x) => (x.data as { ok: boolean }).ok).filter(Boolean)).toHaveLength(1);
});

test('galleries: code in a caption is shown as text; emoji and 120 characters kept, 121 refused', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => { errors.push(`dialog: ${d.message()}`); void d.dismiss(); });
  const path = `${DEMO_COMPANY_ID}/e2e-edge-${RUN}.jpg`;
  const emoji = `🚐☕️ ${'é'.repeat(110)}`.slice(0, 120);
  const set = (caption: string) => db.from('booking_charges').update({ gallery: [{ path, caption_i18n: { en: caption } }] })
    .eq('company_id', DEMO_COMPANY_ID).eq('id', pkg);
  expect((await set('x'.repeat(121))).error).not.toBeNull();
  expect((await set(emoji)).error).toBeNull();
  expect((await set(XSS.slice(0, 120))).error).toBeNull();

  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible({ timeout: 60_000 });
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(ahead(800));
  await page.locator('#wf-return').fill(ahead(807));
  await page.getByTestId('request-adults').fill('2');
  await page.getByTestId(`package-gallery-${pkg}-toggle`).click({ timeout: 30_000 });
  await expect(page.getByTestId(`package-gallery-${pkg}-caption`)).toHaveText(XSS.slice(0, 120));
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss ?? 0)).toBe(0);
  expect(errors).toEqual([]);
});

test('galleries: with 8 photos the editor offers no more', async ({ page }) => {
  const eight = Array.from({ length: 8 }, (_, i) => ({ path: `${DEMO_COMPANY_ID}/e2e-edge-${RUN}-${i}.jpg` }));
  expect((await db.from('booking_charges').update({ gallery: eight }).eq('company_id', DEMO_COMPANY_ID).eq('id', pkg)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/pricing#extras`);
  const card = page.getByTestId(`charge-card-${pkg}`);
  await card.getByTestId('charge-edit').click({ timeout: 60_000 });
  const ed = card.getByTestId(`gallery-editor-${pkg}`);
  await expect(ed).toHaveAttribute('data-count', '8', { timeout: 20_000 });
  await expect(ed.getByTestId('gallery-file')).toHaveCount(0);
  await expect(ed).toContainText('8 of 8');
  await db.from('booking_charges').update({ gallery: [] }).eq('company_id', DEMO_COMPANY_ID).eq('id', pkg);
});

test('e-mail templates: code, emoji and odd characters come out as typed; unknown words left alone', () => {
  const values = { customer_name: 'Ana <b>&</b> 😀', company_name: 'Alpine' };
  const blocks = { details: 'Van: X', note: '', checkin: '' };
  const body = `Hi {customer_name} ${XSS} {not_a_word} {{customer_name}}\n\n[[details]]\n\n[[note]]\n\n¿Qué tal? 🚐`;
  const out = renderBody('request_approved', body, values, blocks);
  expect(out).toContain('Hi Ana <b>&</b> 😀');
  expect(out).toContain(XSS); // plain-text e-mail: shown as typed, never run
  expect(out).toContain('{not_a_word}');
  expect(out).toContain('Van: X');
  expect(out).not.toContain('[[note]]'); // an empty block takes its line away
  expect(out).toContain('¿Qué tal? 🚐');
  expect(renderSubject('Re: {company_name} 🚐', values)).toBe('Re: Alpine 🚐');
  expect(fillPlaceholders('{customer_name}{customer_name}', values)).toBe('Ana <b>&</b> 😀Ana <b>&</b> 😀');
});

test('e-mail templates: 2000 characters is the limit for a body, 200 for a subject', async () => {
  const key = 'request_declined';
  const { data: before } = await db.from('guest_message_settings').select('*').eq('company_id', DEMO_COMPANY_ID).eq('message_key', key).maybeSingle();
  try {
    const at = `${'a'.repeat(1990)}\n[[note]]`;
    const ok = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: key, body_en: at.slice(0, 2000) }, { onConflict: 'company_id,message_key' });
    expect(ok.error).toBeNull();
    const over = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: key, body_en: 'b'.repeat(2001) }, { onConflict: 'company_id,message_key' });
    expect(over.error).not.toBeNull();
    const subj = await db.from('guest_message_settings').upsert({ company_id: DEMO_COMPANY_ID, message_key: key, subject_en: '🚐'.repeat(100) }, { onConflict: 'company_id,message_key' });
    expect(subj.error).toBeNull();
  } finally {
    await db.from('guest_message_settings').delete().eq('company_id', DEMO_COMPANY_ID).eq('message_key', key);
    if (before) await db.from('guest_message_settings').insert(before);
  }
});
