import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID, E2E_BOOKING_PREFIX } from '../fixtures/demo-guard';
import { createTestBooking, companyNowMs, type TestBooking } from '../fixtures/checklist-data';
import { openBookingActions, openPaymentMore } from '../fixtures/booking-page';
import { demoTermsId } from '../fixtures/terms';

// Usability PR 4 "one next step" (Kevin 2026-12-31): the booking page shows ONE big next-step
// button (with WhatsApp and Call beside it) and keeps everything else under "More ⋯", Delete
// apart in red at the bottom; a payment row has one main button and its own More, the e-mail list
// folds to one line and a deposit is refunded in one step; an open guest report comes to the top
// with "Mark handled" and "Add to van issues"; a request card leads with a two-line summary, the
// checks ("Van is free", min stay) and one Approve. Demo companies only: throwaway "E2E-" bookings,
// requests and van issues are deleted afterwards, and the demo settings are put back exactly.

const LOCALE = 'en';
const RUN = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
const GUEST = `E2E-Next-${RUN}`;
// 2097, shifted per run: clear of other specs' request dates (2099) and of the demo's bookings.
const BASE = Date.UTC(2097, 0, 1) + (Math.floor(Date.now() / 1024) % 250) * 86_400_000;
const day = (offset: number) => new Date(BASE + offset * 86_400_000).toISOString().slice(0, 10);
const inbox = (tag: string) => `delivered+${RUN}-${tag}@resend.dev`;
const SETTINGS = 'payments_enabled, payment_iban, deposit_method, deposit_amount, payment_card_enabled, widget_public_enabled, booking_requests_enabled';

test.describe.configure({ mode: 'serial' });

let db: SupabaseClient;
let anon: SupabaseClient;
let fresh: TestBooking; // confirmed, far future
let out: TestBooking;   // on rent now (a guest report is open during the trip)
let original: Record<string, unknown> | null = null;
let paymentsWereOn = false;
const extraBookings: string[] = [];

test.beforeAll(async () => {
  ({ client: db } = await demoStaffClient()); // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  paymentsWereOn = (s as { payments_enabled?: boolean }).payments_enabled === true;
  fresh = await createTestBooking(db);
  const now = await companyNowMs(db);
  out = await createTestBooking(db, { pickupAt: new Date(now - 2 * 86_400_000), returnAt: new Date(now + 2 * 86_400_000) }, 'on_rent');
});

test.afterAll(async () => {
  if (!db) return;
  for (const bk of [fresh, out]) {
    if (!bk) continue;
    await db.from('vehicle_issues').delete().eq('company_id', DEMO_COMPANY_ID).eq('booking_id', bk.bookingId);
    await db.from('bookings').delete().eq('id', bk.bookingId).eq('company_id', DEMO_COMPANY_ID); // payments and reports cascade
  }
  for (const id of extraBookings) await db.from('bookings').delete().eq('id', id).eq('company_id', DEMO_COMPANY_ID);
  await db.from('booking_requests').delete().eq('company_id', DEMO_COMPANY_ID).like('guest_name', 'E2E-Next-%');
  await db.from('customers').delete().eq('company_id', DEMO_COMPANY_ID).like('email', `delivered+${RUN}-%`);
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
});

async function openBooking(page: import('@playwright/test').Page, id: string) {
  await page.goto(`/${LOCALE}/staff/bookings/${id}`);
  await page.addStyleTag({ content: 'vercel-live-feedback { display: none !important; }' });
  await expect(page.getByTestId('booking-steps')).toHaveAttribute('data-loaded', 'true', { timeout: 60_000 });
}

test('booking page: one next-step button with WhatsApp / Call beside it; the rest under More, Delete apart at the bottom', async ({ page }) => {
  await openBooking(page, fresh.bookingId);
  const actions = page.getByTestId('booking-actions');
  const next = actions.getByTestId('booking-next-action');
  await expect(next).toBeVisible({ timeout: 30_000 });
  // The steps bar's current step decides the button: a payment (payments on) or the handover checklist.
  const current = await page.getByTestId('booking-steps').getAttribute('data-current');
  if (current === 'handover') {
    await expect(next).toHaveAttribute('data-kind', 'handover');
    await expect(next).toHaveText(/Start handover/);
    await expect(next).toHaveAttribute('href', new RegExp(`/staff/checklists/${fresh.handoverId}`));
  } else if (current === 'first' || current === 'balance' || current === 'deposit') {
    await expect(next).toHaveAttribute('data-kind', /^(request|received)$/);
  }
  // Only one filled button on the top row; Call (the test booking has a phone) sits beside it.
  await expect(actions.locator('.btn-primary:visible')).toHaveCount(1);
  await expect(actions.getByTestId('booking-action-call')).toHaveAttribute('href', /^tel:/);

  // Jumps, Share, downloads and Delete are folded away until More is opened.
  await expect(page.getByTestId('booking-delete')).toHaveCount(0);
  await expect(page.getByTestId('download-evidence-zip')).toHaveCount(0);
  await openBookingActions(page);
  const menu = page.getByTestId('booking-actions-menu');
  for (const id of ['booking-action-checklists', 'booking-action-contract', 'booking-action-share', 'booking-evidence-pdf', 'download-evidence-zip', 'booking-delete']) {
    await expect(menu.getByTestId(id)).toBeVisible();
  }
  // Delete is the last item, in red, and never right next to a download.
  const order = await menu.locator('[data-testid]').evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')));
  expect(order[order.length - 1]).toBe('booking-delete');
  const before = await menu.getByTestId('booking-delete').evaluate((el) => el.previousElementSibling?.tagName ?? '');
  expect(before).not.toBe('A');
  const red = await menu.getByTestId('booking-delete').evaluate((el) => getComputedStyle(el).color);
  const plain = await menu.getByTestId('booking-action-share').evaluate((el) => getComputedStyle(el).color);
  expect(red).not.toBe(plain);
  // A jump closes the menu and lands on its box.
  await menu.getByTestId('booking-action-contract').click();
  await expect(menu).toHaveCount(0);
  await expect(page.locator('#booking-contract')).toBeInViewport({ timeout: 10_000 });

  // ✎ Edit on the summary opens the edit fields; tapping the summary does too.
  const edit = page.getByTestId('booking-action-edit');
  await edit.click();
  await expect(page.locator('#customer_name')).toBeVisible();
  await edit.click();
  await expect(page.locator('#customer_name')).toHaveCount(0);
  await page.getByTestId('booking-summary-tap').click({ position: { x: 6, y: 6 } });
  await expect(page.locator('#customer_name')).toBeVisible();
});

test('the next-step button does what it says (payments box or the handover checklist)', async ({ page }) => {
  await openBooking(page, fresh.bookingId);
  const next = page.getByTestId('booking-next-action');
  await expect(next).toBeVisible({ timeout: 30_000 });
  const kind = await next.getAttribute('data-kind');
  await next.click();
  if (kind === 'handover') {
    await expect(page).toHaveURL(new RegExp(`/staff/checklists/${fresh.handoverId}`), { timeout: 30_000 });
  } else if (kind === 'request' || kind === 'received') {
    await expect(page.locator('#booking-payments')).toBeInViewport({ timeout: 10_000 });
  }
});

test('payments: one main button per row, the rest under More, e-mails fold to one line, deposit refunded in one step', async ({ page }) => {
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: 'SK3112000000198742637541', deposit_method: 'transfer', deposit_amount: 300, payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const req = await db.rpc('create_payment_request', { p_booking_id: fresh.bookingId, p_kind: 'custom', p_amount: 120, p_due_date: null, p_method: 'transfer' });
  expect(req.error).toBeNull();
  const dep = await db.rpc('create_payment_request', { p_booking_id: fresh.bookingId, p_kind: 'deposit', p_amount: 300, p_due_date: null, p_method: 'transfer' });
  expect(dep.error).toBeNull();
  const depositId = (dep.data as { id: string }).id;
  expect((await db.rpc('update_payment', { p_payment_id: depositId, p_action: 'received', p_amount: 300 })).error).toBeNull();

  await openBooking(page, fresh.bookingId);
  const box = page.getByTestId('booking-payments');
  const custom = box.locator('[data-testid="payment-row"][data-kind="custom"]');
  await expect(custom).toHaveCount(1, { timeout: 30_000 });
  // Open request: "Received" is the main button; edit and withdraw wait under More.
  await expect(custom.getByTestId('payment-received')).toBeVisible();
  await expect(custom.getByTestId('payment-edit')).toHaveCount(0);
  await openPaymentMore(custom);
  await expect(custom.getByTestId('payment-edit')).toBeVisible();
  await expect(custom.getByTestId('payment-cancel')).toBeVisible();
  // The e-mail list is one line until opened.
  const fold = custom.getByTestId('payment-emails-toggle');
  await expect(fold).toHaveAttribute('aria-expanded', 'false');
  await expect(fold).toContainText('E-mails:');
  await expect(custom.getByTestId('payment-emails')).toHaveCount(0);
  await fold.click();
  await expect(custom.getByTestId('payment-emails')).toBeVisible();

  // Paid deposit: "Refund deposit", the whole amount filled in, one confirm.
  const deposit = box.locator('[data-testid="payment-row"][data-kind="deposit"]');
  await expect(deposit.getByTestId('payment-refund-due')).toHaveCount(0); // folded under More
  const refund = deposit.getByTestId('payment-refunded');
  await expect(refund).toHaveText('Refund deposit');
  await refund.click();
  await expect(box.getByTestId('payment-amount')).toHaveValue('300');
  await box.getByTestId('payment-amount').fill('250');
  await expect(box.getByTestId('payment-save')).toHaveText('Confirm refund');
  await box.getByTestId('payment-save').click();
  await expect(deposit).toContainText('partly refunded', { timeout: 20_000 });
  const row = await db.from('booking_payments').select('refund_status, refunded_amount').eq('id', depositId).eq('company_id', DEMO_COMPANY_ID).single();
  expect(row.data!.refund_status).toBe('refunded');
  expect(Number(row.data!.refunded_amount)).toBe(250);

  // Put payments back for the next tests as the company had it.
  if (original && !paymentsWereOn) await db.from('company_settings').update({ payments_enabled: false }).eq('id', DEMO_COMPANY_ID);
});

test('an open guest report comes to the top: WhatsApp / Call, Add to van issues, Mark handled', async ({ page }) => {
  const { data: b } = await db.from('bookings').select('guest_access_token, vehicle_id').eq('id', out.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  const token = b!.guest_access_token as string;
  const vehicleId = (b!.vehicle_id as string | null) ?? null;
  const text = `E2E next-step: awning will not close ${RUN}`;
  const sent = await anon.rpc('guest_submit_report', { p_code: out.bookingNumber, p_token: token, p_kind: 'problem', p_details: { urgency: 'can_drive', description: text }, p_photos: [] });
  expect(sent.data).toMatchObject({ ok: true });

  await openBooking(page, out.bookingId);
  const panel = page.getByTestId('guest-reports');
  await expect(panel).toBeVisible({ timeout: 30_000 });
  // On top: right under the summary and the next-step row, above the checklists.
  await expect.poll(async () => {
    const p = await panel.boundingBox();
    const a = await page.getByTestId('booking-actions').boundingBox();
    const c = await page.getByTestId('booking-checklists-block').boundingBox();
    return !!p && !!a && !!c && a.y < p.y && p.y < c.y;
  }, { timeout: 10_000 }).toBe(true);
  await expect(panel.getByTestId('guest-report-call')).toHaveAttribute('href', /^tel:/);
  const report = panel.locator('[data-testid="guest-report"][data-kind="problem"]');
  await expect(report.getByTestId('guest-report-status')).toHaveCount(0); // no dropdown any more

  const add = report.getByTestId('guest-report-add-issue');
  if (!vehicleId) {
    await expect(add).toBeDisabled(); // a booking without a van can't add a van issue
  } else {
    await add.click();
    await expect(report.getByTestId('guest-report-msg')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
    await expect(add).toHaveAttribute('data-added', 'true');
    await expect(add).toBeDisabled();
    const { data: issues } = await db.from('vehicle_issues').select('company_id, vehicle_id, title, description, resolved')
      .eq('company_id', DEMO_COMPANY_ID).eq('booking_id', out.bookingId);
    expect(issues).toHaveLength(1);
    expect(issues![0]).toMatchObject({ company_id: DEMO_COMPANY_ID, vehicle_id: vehicleId, title: text, resolved: false });
    expect(String(issues![0].description)).toContain('guest report');
  }

  // One tap: "Mark handled" (the reply is optional).
  await report.getByTestId('guest-report-handled').click();
  await expect(panel.locator('[data-testid="guest-report"][data-kind="problem"]')).toHaveAttribute('data-status', 'handled', { timeout: 20_000 });
  await expect(panel.locator('[data-testid="guest-report"][data-kind="problem"]').getByTestId('guest-report-handled')).toHaveCount(0);
});

test('request card: two-line summary, "Van is free" check, one Approve; Change / Decline / Message open on demand', async ({ page }) => {
  const { data: s } = await db.from('company_settings').select('widget_vehicle_ids').eq('id', DEMO_COMPANY_ID).single();
  const listed = ((s as { widget_vehicle_ids?: string[] | null } | null)?.widget_vehicle_ids ?? []) as string[];
  let vq = db.from('vehicles').select('id, name').eq('company_id', DEMO_COMPANY_ID).order('name').limit(1);
  if (listed.length) vq = vq.in('id', listed);
  const { data: vehicles } = await vq;
  expect(vehicles?.length, 'demo widget needs at least one vehicle').toBe(1);
  const vehicleId = vehicles![0].id as string;
  expect((await db.from('company_settings').update({ widget_public_enabled: true, booking_requests_enabled: true }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  const termsId = await demoTermsId(db);
  const submit = async (from: string, to: string, tag: string) => {
    const { data, error } = await anon.rpc('submit_booking_request', {
      p_company_id: DEMO_COMPANY_ID, p_vehicle_id: vehicleId, p_pickup_date: from, p_return_date: to,
      p_guest_name: GUEST, p_guest_email: inbox(tag), p_locale: 'en', p_estimated_total: 480, p_terms_document_id: termsId,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    return (data as { id: string }).id;
  };
  const freeId = await submit(day(0), day(4), 'free');
  const takenId = await submit(day(30), day(34), 'taken');
  // A booking on the same van over the second request's dates: that card says the van is taken.
  const number = `${E2E_BOOKING_PREFIX}NX${Date.now()}`;
  const ins = await db.from('bookings').insert({
    company_id: DEMO_COMPANY_ID, booking_number: number, status: 'confirmed', vehicle_id: vehicleId,
    pickup_at: `${day(31)}T15:00:00Z`, return_at: `${day(33)}T10:00:00Z`, customer_name: 'E2E Next Clash', customer_phone: '+000000000',
    internal_notes: 'Created by the Playwright e2e suite (booking-next-step). Safe to delete.',
  }).select('id').single();
  expect(ins.error).toBeNull();
  extraBookings.push(ins.data!.id as string);

  await page.goto(`/${LOCALE}/staff/requests`);
  const card = page.getByTestId(`request-card-${freeId}`);
  await expect(card).toBeVisible({ timeout: 30_000 });
  const summary = card.getByTestId('request-summary');
  await expect(summary).toContainText(GUEST);
  await expect(summary).toContainText(/4 (nights|days)|5 days/);
  await expect(summary).toContainText(`${day(0)} → ${day(4)}`);
  await expect(card.getByTestId('request-check-free')).toHaveAttribute('data-ok', 'true', { timeout: 20_000 });
  await expect(card.getByTestId('request-check-free')).toContainText('Van is free');

  // One filled button; price, note and the decline reason stay folded until asked for.
  await expect(card.locator('.btn-primary:visible')).toHaveCount(1);
  await expect(card.getByTestId('confirm-request')).toContainText('Approve');
  await expect(card.getByTestId('confirm-price')).toHaveCount(0);
  await expect(card.getByTestId('decline-reason')).toHaveCount(0);
  await card.getByTestId('request-change').click();
  await expect(card.getByTestId('confirm-price')).toBeVisible();
  await expect(card.getByTestId('confirm-note')).toBeVisible();
  await card.getByTestId('request-decline-open').click();
  await expect(card.getByTestId('decline-reason')).toBeVisible();
  await expect(card.getByTestId('decline-request')).toBeVisible();
  await expect(card.getByTestId('request-message')).toHaveAttribute('href', new RegExp(`^mailto:${inbox('free').replace(/[+.]/g, '\\$&')}`));

  const taken = page.getByTestId(`request-card-${takenId}`);
  await expect(taken.getByTestId('request-check-free')).toHaveAttribute('data-ok', 'false', { timeout: 20_000 });
  await expect(taken.getByTestId('request-check-free')).toContainText(number);
});

test('every new text exists in all 5 languages', async () => {
  const fs = await import('node:fs');
  const keys = [
    'bookingSteps.nextAction.approve', 'bookingSteps.nextAction.request', 'bookingSteps.nextAction.received', 'bookingSteps.nextAction.handover',
    'bookingSteps.nextAction.continueHandover', 'bookingSteps.nextAction.contract', 'bookingSteps.nextAction.return', 'bookingSteps.nextAction.continueReturn',
    'bookingDetail.layout.call', 'bookingDetail.layout.moreActions', 'bookingDetail.layout.cancelBooking',
    'guestReports.whatsappGreeting', 'guestReports.call', 'guestReports.replyOptional', 'guestReports.markHandled', 'guestReports.markFound',
    'guestReports.markNotFound', 'guestReports.saveReply', 'guestReports.addIssue', 'guestReports.issueOnList', 'guestReports.issueNoVan',
    'guestReports.issueAdded', 'guestReports.issueFailed', 'guestReports.issueSource',
    'staffRequests.summaryTravellers', 'staffRequests.checks.free', 'staffRequests.checks.taken', 'staffRequests.checks.minStayOk',
    'staffRequests.checks.minStayFail', 'staffRequests.approve', 'staffRequests.approvePrice', 'staffRequests.change', 'staffRequests.declineLink', 'staffRequests.message',
    'bookingPayments.emails.fold', 'bookingPayments.more', 'bookingPayments.refundDeposit', 'bookingPayments.confirmRefund', 'bookingPayments.voucherLeft',
  ];
  for (const l of ['en', 'sk', 'cs', 'de', 'pl']) {
    const m = JSON.parse(fs.readFileSync(`messages/${l}.json`, 'utf8'));
    for (const k of keys) {
      const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], m);
      expect(typeof v, `${l}: ${k}`).toBe('string');
    }
  }
});
