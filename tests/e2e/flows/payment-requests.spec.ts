import { test, expect } from '@playwright/test';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { demoStaffClient, requireEnv, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { openPaymentMore } from '../fixtures/booking-page';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { autoBalanceDecision, nextPayments, termsFrom, type PaymentTerms } from '../../../lib/payments/terms';
import { epcPayload, isValidIban, paymentQrPayload, spaydPayload } from '../../../lib/payments/qr';
import { matchStatement, parseStatement, paymentsCsv } from '../../../lib/payments/bankImport';

// Guest payments (migrations 161/162): payment requests (pro formas) with bank details and a QR
// code, "Received", the nightly balance rule, card checkout gating, bank statement matching and
// the accounting export. Demo companies only: the test booking ("E2E-…", far future) and its
// requests are deleted afterwards, and the demo payment settings are put back exactly.
// The file is not named guest-*.spec so it does not also run in the guest project.

const LOCALE = 'en';
const IBAN = 'SK3112000000198742637541'; // a valid example IBAN (mod-97)

let db: SupabaseClient;
let anon: SupabaseClient;
let tb: TestBooking;
let token = '';
let original: Record<string, unknown> | null = null;
let originalPrice: unknown = null;

test.describe.configure({ mode: 'serial' });

const SETTINGS = 'payments_enabled, payment_iban, payment_bic, payment_account_name, payment_first_kind, payment_first_value, payment_first_due_days, payment_default_method, payment_own_invoice, deposit_method, deposit_amount, payment_auto_balance, payment_card_enabled';

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  anon = createClient(requireEnv('NEXT_PUBLIC_SUPABASE_URL'), requireEnv('NEXT_PUBLIC_SUPABASE_ANON_KEY'), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  tb = await createTestBooking(db); // far-future, confirmed
  const b = await db.from('bookings').select('guest_access_token, agreed_price').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = b.data!.guest_access_token as string;
  originalPrice = b.data!.agreed_price;
  expect((await db.from('bookings').update({ agreed_price: 1000 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: IBAN, payment_bic: 'TATRSKBX', payment_account_name: 'Alpine Demo',
    payment_first_kind: 'percent', payment_first_value: 50, payment_first_due_days: 3, payment_default_method: 'transfer',
    payment_own_invoice: false, deposit_method: 'handover', deposit_amount: 1000, payment_auto_balance: true, payment_card_enabled: false,
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) {
    await db.from('bookings').update({ agreed_price: originalPrice ?? null }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
    await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // requests cascade
  }
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Pure rules ──────────────────────────────────────────────────────────────
const terms = (patch: Partial<PaymentTerms> = {}): PaymentTerms => ({ ...termsFrom({ payments_enabled: true }), ...patch });

test('payment terms: first payment, late booking in full, balance later, transfer deposit', () => {
  const t = terms({ firstValue: 50, firstDueDays: 3, balanceDueDays: 30, payInFullDays: 14 });
  expect(nextPayments({ terms: t, total: 1000, today: '2027-01-01', pickup: '2027-06-01', existing: [], stage: 'approval' }))
    .toEqual([{ kind: 'first', amount: 500, dueDate: '2027-01-04' }]);
  // Booked 10 days before pickup: 100% at once.
  expect(nextPayments({ terms: t, total: 1000, today: '2027-05-22', pickup: '2027-06-01', existing: [], stage: 'approval' }))
    .toEqual([{ kind: 'full', amount: 1000, dueDate: '2027-05-25' }]);
  // Balance 30 days before pickup; the transfer deposit (due 7 days before pickup) is not asked a
  // month early with it (Kevin 2026-12-29), only once it is due within first_due_days.
  const withDeposit = terms({ balanceDueDays: 30, depositMethod: 'transfer', depositAmount: 800, depositDueDays: 7 });
  expect(nextPayments({ terms: withDeposit, total: 1000, today: '2027-05-01', pickup: '2027-06-01',
    existing: [{ kind: 'first', amount: 500, status: 'paid' }], stage: 'balance' }))
    .toEqual([{ kind: 'balance', amount: 500, dueDate: '2027-05-02' }]);
  expect(nextPayments({ terms: withDeposit, total: 1000, today: '2027-05-23', pickup: '2027-06-01',
    existing: [{ kind: 'first', amount: 500, status: 'paid' }], stage: 'balance' }))
    .toEqual([{ kind: 'balance', amount: 500, dueDate: '2027-05-23' }, { kind: 'deposit', amount: 800, dueDate: '2027-05-25' }]);
  // Everything requested: nothing new.
  expect(nextPayments({ terms: t, total: 1000, today: '2027-05-01', pickup: '2027-06-01',
    existing: [{ kind: 'first', amount: 500, status: 'paid' }, { kind: 'balance', amount: 500, status: 'requested' }], stage: 'balance' })).toEqual([]);
});

test('nightly balance: sends only when the first payment is paid; an unpaid one goes to the manager', () => {
  const t = terms({ balanceDueDays: 30 });
  const base = { terms: t, today: '2027-05-10', pickup: '2027-06-01' };
  expect(autoBalanceDecision({ ...base, existing: [{ kind: 'first', amount: 500, status: 'paid' }] })).toBe('send');
  expect(autoBalanceDecision({ ...base, existing: [{ kind: 'first', amount: 500, status: 'requested' }] })).toBe('manager');
  expect(autoBalanceDecision({ ...base, existing: [{ kind: 'first', amount: 500, status: 'partly_paid' }] })).toBe('manager');
  expect(autoBalanceDecision({ ...base, existing: [] })).toBe('skip'); // never requested: manager starts it
  expect(autoBalanceDecision({ ...base, today: '2027-04-01', existing: [{ kind: 'first', amount: 500, status: 'paid' }] })).toBe('skip'); // too early
  expect(autoBalanceDecision({ ...base, existing: [{ kind: 'full', amount: 1000, status: 'requested' }] })).toBe('skip');
  expect(autoBalanceDecision({ ...base, terms: { ...t, autoBalance: false }, existing: [{ kind: 'first', amount: 500, status: 'paid' }] })).toBe('skip');
});

test('payment QR codes: EPC for euro, SPAYD for koruna; IBAN check', () => {
  expect(isValidIban(IBAN)).toBe(true);
  expect(isValidIban('SK3112000000198742637542')).toBe(false);
  const epc = epcPayload({ iban: IBAN, bic: 'TATRSKBX', name: 'Alpine Demo', amount: 500, currency: 'EUR', reference: 'AC-1 PF-2027-0001' });
  expect(epc.split('\n').slice(0, 4)).toEqual(['BCD', '002', '1', 'SCT']);
  expect(epc).toContain('EUR500.00');
  expect(epc).toContain(IBAN);
  expect(spaydPayload({ iban: 'CZ6508000000192000145399', bic: '', name: 'X', amount: 1200, currency: 'CZK', reference: 'R' })).toMatch(/^SPD\*1\.0\*/);
  expect(paymentQrPayload({ iban: IBAN, bic: '', name: 'X', amount: 10, currency: 'EUR', reference: 'R' })).toContain('BCD');
});

test('bank statement: CAMT and CSV credits are matched by pro forma or booking number', () => {
  const camt = '<Document><BkToCstmrStmt><Stmt><Ntry><Amt Ccy="EUR">500.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2027-01-03</Dt></BookgDt>'
    + '<NtryDtls><TxDtls><RmtInf><Ustrd>AC-77 PF-2027-0005</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>'
    + '<Ntry><Amt Ccy="EUR">20.00</Amt><CdtDbtInd>DBIT</CdtDbtInd></Ntry></Stmt></BkToCstmrStmt></Document>';
  const csv = 'Datum;Betrag;Währung;Verwendungszweck\n04.01.2027;"700,00";EUR;Zahlung AC88\n05.01.2027;-5,00;EUR;fee\n';
  const entries = [...parseStatement(camt), ...parseStatement(csv)];
  expect(entries.map((e) => [e.date, e.amount])).toEqual([['2027-01-03', 500], ['2027-01-04', 700]]);
  const m = matchStatement(entries, [
    { id: 'a', number: 'PF-2027-0005', bookingNumber: 'AC-77', open: 500, currency: 'EUR', dueDate: '2027-01-05' },
    { id: 'b', number: 'PF-2027-0006', bookingNumber: 'AC-88', open: 500, currency: 'EUR', dueDate: '2027-01-01' },
    { id: 'c', number: 'PF-2027-0007', bookingNumber: 'AC-88', open: 500, currency: 'EUR', dueDate: '2027-02-01' },
  ]);
  expect(m[0].by).toBe('number');
  expect(m[0].payments).toEqual([{ id: 'a', number: 'PF-2027-0005', amount: 500 }]);
  expect(m[1].by).toBe('booking');
  expect(m[1].payments).toEqual([{ id: 'b', number: 'PF-2027-0006', amount: 500 }, { id: 'c', number: 'PF-2027-0007', amount: 200 }]);
  const out = paymentsCsv([{ number: 'PF-2027-0005', bookingNumber: 'AC-77', customer: 'A; B', kind: 'first', method: 'transfer', amount: 500, paid: 500, currency: 'EUR', paidAt: '2027-01-03T10:00:00Z', invoice: 'to issue', dueDate: '2027-01-05' }]);
  expect(out.split('\r\n')[1]).toBe('PF-2027-0005;AC-77;"A; B";first;transfer;500.00;500.00;EUR;2027-01-03;to issue;2027-01-05;');
});

// ── Database: who may do what ────────────────────────────────────────────────
test('guests and strangers cannot read or create payments; server-only functions stay closed', async () => {
  const read = await anon.from('booking_payments').select('id').eq('company_id', DEMO_COMPANY_ID);
  expect(read.data ?? []).toEqual([]);
  const create = await anon.rpc('create_payment_request', { p_booking_id: tb.bookingId, p_kind: 'custom', p_amount: 10, p_due_date: null });
  expect(create.error).not.toBeNull();
  const sys = await db.rpc('payment_system_create', { p_company_id: DEMO_COMPANY_ID, p_booking_id: tb.bookingId, p_kind: 'custom', p_amount: 10, p_due_date: null });
  expect(sys.error).not.toBeNull(); // service role only, even for staff
  const mark = await db.rpc('payment_system_mark', { p_payment_id: tb.bookingId, p_action: 'emailed' });
  expect(mark.error).not.toBeNull();
  const connect = await anon.rpc('set_company_connect', { p_account_id: 'acct_1234567890', p_status: 'active' });
  expect(connect.error).not.toBeNull();
  // A wrong token sees nothing.
  const wrong = await anon.rpc('get_guest_payments', { p_code: tb.bookingNumber, p_token: '00000000-0000-4000-8000-000000000000' });
  expect(wrong.data).toBeNull();
});

// ── Staff and guest screens ──────────────────────────────────────────────────
test('the manager sends the first payment request, the guest sees bank details and QR, staff mark it received', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await box.getByTestId('payments-request-first').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  const row = box.getByTestId('payment-row').first();
  await expect(row).toHaveAttribute('data-kind', 'first', { timeout: 20_000 });
  await expect(row).toHaveAttribute('data-status', 'requested');

  const { data: pays } = await db.from('booking_payments').select('id, number, amount, status, kind').eq('booking_id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID);
  expect(pays).toHaveLength(1);
  expect(Number(pays![0].amount)).toBe(500);
  expect(pays![0].number).toMatch(/^PF-\d{4}-\d{4}$/);

  // The guest page (secret token): the request, IBAN, a QR code; no card button (card is off).
  const guest = await anon.rpc('get_guest_payments', { p_code: tb.bookingNumber, p_token: token });
  expect(guest.error).toBeNull();
  expect((guest.data as { payments: unknown[] }).payments).toHaveLength(1);
  await page.goto(`/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=${token}`);
  const gp = page.getByTestId('guest-payments');
  await expect(gp).toBeVisible({ timeout: 30_000 });
  await expect(gp.getByTestId('guest-iban')).toContainText('SK31 1200');
  await expect(gp.getByTestId('guest-pay-qr').locator('svg')).toBeVisible();
  await expect(gp.getByTestId('guest-pay-card')).toHaveCount(0);
  await expect(gp.getByTestId('guest-deposit-note')).toBeVisible();

  // Card offered but no connected Stripe account: still no card checkout.
  const card = await anon.rpc('get_guest_card_checkout', { p_code: tb.bookingNumber, p_token: token, p_payment_id: pays![0].id });
  expect(card.data).toBeNull();

  // Back on the booking: Received (any staff), status paid, tax invoice to issue.
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box2 = page.getByTestId('booking-payments');
  await box2.getByTestId('payment-received').click();
  await expect(box2.getByTestId('payment-amount')).toHaveValue('500');
  await box2.getByTestId('payment-save').click();
  await expect(box2.getByTestId('payment-row').first()).toHaveAttribute('data-status', 'paid', { timeout: 20_000 });
  const after = await db.from('booking_payments').select('status, paid_amount, invoice_status').eq('id', pays![0].id).single();
  expect(after.data).toMatchObject({ status: 'paid', invoice_status: 'to_send' });
  expect(Number(after.data!.paid_amount)).toBe(500);
});

test('a custom request can be given more time and cancelled; the balance is requested on demand', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await box.getByTestId('payments-custom-toggle').click();
  const form = box.getByTestId('payments-custom-form');
  await form.getByTestId('custom-amount').fill('42');
  await form.getByTestId('custom-send').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  const custom = box.locator('[data-testid="payment-row"][data-kind="custom"]');
  await expect(custom).toHaveCount(1, { timeout: 20_000 });
  // The test booking has no guest e-mail: the box says the request was not e-mailed (Fejfar fix 2026-12-23).
  await expect(box.getByTestId('payments-msg')).toContainText('not e-mailed');

  await openPaymentMore(custom); // Usability PR 4: edit and withdraw are under the row's More
  await custom.getByTestId('payment-edit').click();
  await box.getByTestId('payment-due').fill('2030-01-15');
  await box.getByTestId('payment-save').click();
  await expect.poll(async () => (await db.from('booking_payments').select('due_date').eq('booking_id', tb.bookingId).eq('kind', 'custom').single()).data?.due_date, { timeout: 15_000 }).toBe('2030-01-15');

  await openPaymentMore(box.locator('[data-testid="payment-row"][data-kind="custom"]'));
  await box.locator('[data-testid="payment-row"][data-kind="custom"]').getByTestId('payment-cancel').click();
  await page.getByTestId('confirm-ok').click(); // the app's own dialog, not the browser's
  await expect(box.locator('[data-testid="payment-row"][data-kind="custom"]')).toHaveCount(0, { timeout: 20_000 });

  await box.getByTestId('payments-request-balance').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  await expect(box.locator('[data-testid="payment-row"][data-kind="balance"]')).toHaveCount(1, { timeout: 20_000 });
  const bal = await db.from('booking_payments').select('amount').eq('booking_id', tb.bookingId).eq('kind', 'balance').single();
  expect(Number(bal.data!.amount)).toBe(500);
});

test('payment settings: card cost warning for staff, saved terms', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/company#payments`);
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(s.getByTestId('pay-iban')).toHaveValue(IBAN);
  await expect(s.getByTestId('pay-card-warning')).toBeVisible();
  // Only a change is saved: go via 29 so 30 is a change even if it was 30 already.
  for (const v of ['29', '30']) {
    await s.getByTestId('pay-first-value').fill(v);
    await page.getByTestId('company-save-bar').locator('button[type="submit"]').click(); // the page's one Save
    await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  }
  const v = await db.from('company_settings').select('payment_first_value').eq('id', DEMO_COMPANY_ID).single();
  expect(Number(v.data!.payment_first_value)).toBe(30);
  await s.getByTestId('pay-iban').fill('SK00 1234');
  await page.getByTestId('company-save-bar').locator('button[type="submit"]').click(); // the page's one Save
  await expect(s.getByTestId('pay-msg')).toHaveText(/valid IBAN/);
});

test('reports: the accounting export downloads the received payment', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const tools = page.getByTestId('payments-tools');
  await expect(tools).toBeVisible({ timeout: 30_000 });
  const month = new Date().toISOString().slice(0, 7);
  await tools.getByTestId('payments-export-month').fill(month);
  const [dl] = await Promise.all([page.waitForEvent('download'), tools.getByTestId('payments-export').click()]);
  expect(dl.suggestedFilename()).toBe(`payments-${month}.csv`);
  await expect(tools.getByTestId('payments-tools-msg')).toBeVisible();
});
