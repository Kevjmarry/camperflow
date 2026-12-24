import { test, expect, type Page } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, ALPINE_B_DEMO_ID } from '../fixtures/demo-guard';
import { TERMS_FIXTURES, currentDemoTerms, demoTermsId, latestRetiredDemoTerms, publishFixture } from '../fixtures/terms';

// Digital booking flow, Phase 1 PR 2 (migration 105): guests accept the T&C with their request.
// Alpine demo company only. It keeps a published English test version (fixtures/terms.ts); this
// spec publishes the other fixture at most once a day, so the previous version can be checked as
// outdated without adding a version on every run.
// The widget and requests are switched on for the run and the company notification address is
// Resend's test inbox (so is the guest), then everything is put back. "E2E-" requests are deleted.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Terms-${RUN} Tester`; // first name + surname (216)
const TEST_INBOX = 'delivered@resend.dev';
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 300) * 86_400_000;
const d = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const mail = (tag: string) => `e2e+${RUN}-${tag}@example.com`;

test.describe.configure({ mode: 'serial' });
test.skip(DEMO_COMPANY_ID !== ALPINE_B_DEMO_ID, 'publishes E2E test documents: Demo B only, so the Alpine demo keeps its sample terms and contract');

let db: SupabaseClient;
let anon: SupabaseClient;
let vehicleId: string;
let previousId: string;
let currentId: string;
let currentSha: string;
let original: { widget_public_enabled: boolean; booking_requests_enabled: boolean; widget_request_email: string | null } | null = null;

type SubmitResult = { ok: boolean; id?: string; token?: string; error?: string; terms?: { id: string; version: number } };

async function submit(pickup: string, ret: string, email: string, extra: Record<string, unknown> = {}): Promise<SubmitResult> {
  const { data, error } = await anon.rpc('submit_booking_request', {
    p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: pickup, p_return_date: ret,
    p_guest_name: GUEST, p_guest_email: email, p_locale: LOCALE, ...extra,
  });
  expect(error).toBeNull();
  return data as SubmitResult;
}

async function acceptanceFor(requestId: string) {
  const { data, error } = await db
    .from('terms_acceptances')
    .select('legal_document_id, document_sha256, guest_email, locale, ip, user_agent, emailed_at, email_message_id')
    .eq('booking_request_id', requestId);
  expect(error).toBeNull();
  return data ?? [];
}

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in the demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: settings, error } = await db
    .from('company_settings')
    .select('widget_public_enabled, booking_requests_enabled, widget_request_email, widget_vehicle_ids')
    .eq('id', DEMO_COMPANY_ID)
    .single();
  expect(error).toBeNull();
  original = {
    widget_public_enabled: settings!.widget_public_enabled,
    booking_requests_enabled: settings!.booking_requests_enabled,
    widget_request_email: settings!.widget_request_email,
  };
  const listed = (settings!.widget_vehicle_ids ?? []) as string[];
  let vQuery = db.from('vehicles').select('id').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vQuery = vQuery.in('id', listed);
  const { data: vehicles } = await vQuery;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  vehicleId = vehicles![0].id;

  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Terms-%');
  const on = await db
    .from('company_settings')
    .update({ widget_public_enabled: true, booking_requests_enabled: true, widget_request_email: TEST_INBOX })
    .eq('id', DEMO_COMPANY_ID);
  expect(on.error).toBeNull();

  // Publish the fixture that is not current (the old one becomes "outdated"), but at most once a
  // day: otherwise reuse the current version and the latest retired one.
  const currentBefore = await demoTermsId(db);
  const prev = (await currentDemoTerms(db))!;
  const retired = await latestRetiredDemoTerms(db);
  const fresh = Date.now() - new Date(prev.published_at).getTime() < 24 * 3_600_000;
  if (fresh && retired) {
    previousId = retired;
    currentId = prev.id;
    currentSha = prev.sha256;
  } else {
    previousId = currentBefore;
    const next = TERMS_FIXTURES.find((f) => f.sha !== prev.sha256)!;
    currentId = await publishFixture(db, next);
    currentSha = next.sha;
  }
});

test.afterAll(async () => {
  if (!db) return;
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Terms-%');
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test('publishing a new version retires the old one; the widget gets the current one', async () => {
  expect(currentId).not.toBe(previousId);
  const { data: rows } = await db.from('legal_documents').select('id, retired_at').in('id', [previousId, currentId]);
  expect(rows!.find((r) => r.id === previousId)!.retired_at).not.toBeNull();
  expect(rows!.find((r) => r.id === currentId)!.retired_at).toBeNull();

  const { data: widget } = await anon.rpc('get_widget_terms', { p_company_id: DEMO_COMPANY_ID, p_locale: 'de' });
  expect(widget).toMatchObject({ id: currentId, locale: 'en' }); // no German version: falls back

  // A published version cannot be changed, not even by a manager.
  const change = await db.from('legal_documents').update({ title: 'changed' }).eq('id', currentId).select('id');
  expect(change.data ?? []).toHaveLength(0);
});

test('a request without the current T&C is refused', async () => {
  expect(await submit(d(0), d(2), mail('a'))).toEqual({ ok: false, error: 'terms_required' });
  expect(await submit(d(0), d(2), mail('a'), { p_terms_document_id: previousId })).toEqual({ ok: false, error: 'terms_outdated' });
  expect(await submit(d(0), d(2), mail('a'), { p_terms_document_id: '00000000-0000-4000-8000-000000000000' }))
    .toEqual({ ok: false, error: 'terms_outdated' });
});

test('an accepted request stores which version, when, from where; only staff can read it', async () => {
  const res = await submit(d(10), d(12), mail('b'), { p_terms_document_id: currentId, p_ip: '203.0.113.7', p_user_agent: 'e2e-agent' });
  expect(res).toMatchObject({ ok: true, terms: { id: currentId } });

  const rows = await acceptanceFor(res.id!);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    legal_document_id: currentId, document_sha256: currentSha, guest_email: mail('b'), locale: LOCALE,
    ip: '203.0.113.7', user_agent: 'e2e-agent', emailed_at: null,
  });

  const anonRead = await anon.from('terms_acceptances').select('id').eq('booking_request_id', res.id!);
  expect(anonRead.data ?? []).toHaveLength(0);

  // "Emailed" can be recorded once, and only with the request's secret token.
  const wrong = await anon.rpc('mark_terms_emailed', { p_request_id: res.id, p_token: '00000000-0000-4000-8000-000000000000', p_message_id: 'x' });
  expect(wrong.data).toBe(false);
  const right = await anon.rpc('mark_terms_emailed', { p_request_id: res.id, p_token: res.token, p_message_id: 'e2e-msg' });
  expect(right.data).toBe(true);
  const again = await anon.rpc('mark_terms_emailed', { p_request_id: res.id, p_token: res.token, p_message_id: 'y' });
  expect(again.data).toBe(false);
  expect((await acceptanceFor(res.id!))[0].email_message_id).toBe('e2e-msg');
});

async function openForm(page: Page, pickup: string, ret: string, email: string) {
  await page.goto(`/${LOCALE}/widget/${DEMO_COMPANY_ID}`);
  await page.getByRole('button', { name: 'Request booking' }).first().click();
  await expect(page.getByTestId('request-form')).toBeVisible();
  const select = page.locator('#wf-vehicle');
  if (await select.count()) await select.selectOption(vehicleId);
  await page.locator('#wf-pickup').fill(pickup);
  await page.locator('#wf-return').fill(ret);
  await page.getByTestId('request-adults').fill('2'); // required since migration 112
  await page.locator('#wf-name').fill(GUEST.split(' ')[0]);
  await page.locator('#wf-last-name').fill('Tester');
  await page.locator('#wf-email').fill(email);
  await page.locator('#wf-phone').fill('+421 900 123 456');
  // 218: the address is required (typed in; the search list is tested in guest-address.spec.ts).
  await page.getByTestId('wf-address-street').fill('Hlavná 1');
  await page.getByTestId('wf-address-city').fill('Bratislava');
  await page.waitForTimeout(3500); // the API ignores forms sent within 3 seconds (bot check)
}

test('the widget asks for the T&C, links the PDF and records the acceptance', async ({ page }) => {
  await openForm(page, d(20), d(24), TEST_INBOX); // 4 nights: the demo price list has a 4-night minimum
  const box = page.getByTestId('terms-accept');
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId('terms-link')).toHaveAttribute('href', new RegExp(`/legal-documents/.*${currentSha}\\.pdf$`));

  // Not ticked: nothing is sent.
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-error')).toContainText('accept the terms');
  const none = await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST).eq('pickup_date', d(20));
  expect(none.data ?? []).toHaveLength(0);

  await box.check();
  await page.getByTestId('request-submit').click();
  await expect(page.getByTestId('request-success')).toBeVisible({ timeout: 20_000 });

  const { data: reqs } = await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST).eq('pickup_date', d(20));
  expect(reqs).toHaveLength(1);
  const rows = await acceptanceFor(reqs![0].id);
  expect(rows).toHaveLength(1);
  expect(rows[0].legal_document_id).toBe(currentId);
  expect(rows[0].user_agent).toBeTruthy();
  // The guest email went out with the PDF attached (Resend test inbox).
  expect(rows[0].emailed_at).not.toBeNull();
});

test('staff see the accepted version on the request card', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('camperflow:install-dismissed', '1'));
  const { data: reqs } = await db.from('booking_requests').select('id').eq('company_id', DEMO_COMPANY_ID).eq('guest_name', GUEST).eq('pickup_date', d(20));
  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${reqs![0].id}`);
  await expect(card).toBeVisible({ timeout: 20_000 });
  await expect(card.getByTestId('request-terms')).toContainText('(EN) accepted');
  await expect(card.getByTestId('request-terms')).toContainText('PDF emailed');
});
