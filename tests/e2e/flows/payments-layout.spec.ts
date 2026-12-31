import { test, expect, type Page, type Locator } from '@playwright/test';
import { demoStaffClient, DEMO_COMPANY_ID } from '../fixtures/demo-guard';
import { createTestBooking, type TestBooking } from '../fixtures/checklist-data';
import { openPaymentEmails, openPaymentMore } from '../fixtures/booking-page';
import type { SupabaseClient } from '@supabase/supabase-js';

// Guest payments: every button and link added in #144, pressed on each screen (booking page,
// guest page, Company → Payments, Reports), plus layout checks on the phone and desktop
// viewports: nothing sticks out sideways, buttons look like the other buttons on the page,
// headings match their neighbours. A screenshot of each screen is attached to the report.
// Demo companies only: the test booking ("E2E-…", far future) and its requests are deleted
// afterwards and the demo payment settings are put back exactly. Nothing is sent to Stripe.

const LOCALE = 'en';
const IBAN = 'SK3112000000198742637541';
const SETTINGS = 'payments_enabled, payment_iban, payment_bic, payment_account_name, payment_first_kind, payment_first_value, payment_first_due_days, payment_default_method, payment_own_invoice, deposit_method, deposit_amount, deposit_due_days, payment_auto_balance, payment_card_enabled, payment_card_scope';

let db: SupabaseClient;
let tb: TestBooking;
let token = '';
let original: Record<string, unknown> | null = null;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  db = (await demoStaffClient()).client; // aborts unless the user is in a demo company
  const { data: s, error } = await db.from('company_settings').select(SETTINGS).eq('id', DEMO_COMPANY_ID).single();
  expect(error).toBeNull();
  original = s as Record<string, unknown>;
  tb = await createTestBooking(db);
  const b = await db.from('bookings').select('guest_access_token').eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID).single();
  token = b.data!.guest_access_token as string;
  expect((await db.from('bookings').update({ agreed_price: 1000 }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  expect((await db.from('company_settings').update({
    payments_enabled: true, payment_iban: IBAN, payment_bic: 'TATRSKBX', payment_account_name: 'Alpine Demo',
    payment_first_kind: 'percent', payment_first_value: 50, payment_first_due_days: 3, payment_default_method: 'transfer',
    payment_own_invoice: false, deposit_method: 'handover', deposit_amount: 1000, payment_auto_balance: true,
    payment_card_enabled: false, payment_card_scope: 'non_eu',
  }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
});

test.afterAll(async () => {
  if (tb?.bookingId) await db.from('bookings').delete().eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID); // requests cascade
  if (original) await db.from('company_settings').update(original).eq('id', DEMO_COMPANY_ID);
});

// ── Layout helpers ──────────────────────────────────────────────────────────
async function noSideScroll(page: Page) {
  const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(extra, 'page scrolls sideways').toBeLessThanOrEqual(1);
}

/** Every visible element matched by `items` lies inside the viewport width. */
async function fitsWidth(page: Page, items: Locator) {
  const vw = page.viewportSize()!.width;
  for (const el of await items.all()) {
    if (!(await el.isVisible())) continue;
    const b = await el.boundingBox();
    if (!b) continue;
    expect(b.x, `left edge of ${await el.evaluate((n) => n.outerHTML.slice(0, 80))}`).toBeGreaterThanOrEqual(-1);
    expect(b.x + b.width, `right edge of ${await el.evaluate((n) => n.outerHTML.slice(0, 80))}`).toBeLessThanOrEqual(vw + 1);
  }
}

const style = (l: Locator, prop: string) => l.evaluate((n, p) => getComputedStyle(n).getPropertyValue(p), prop);

/** New buttons use the same font size and corner radius as a reference button, and are easy to tap. */
async function sameButtonLook(buttons: Locator, reference: Locator) {
  const [font, radius] = [await style(reference, 'font-size'), await style(reference, 'border-top-left-radius')];
  for (const btn of await buttons.all()) {
    if (!(await btn.isVisible())) continue;
    const name = (await btn.textContent())?.trim();
    expect(await style(btn, 'font-size'), `font size of "${name}"`).toBe(font);
    expect(await style(btn, 'border-top-left-radius'), `corners of "${name}"`).toBe(radius);
    expect((await btn.boundingBox())!.height, `height of "${name}"`).toBeGreaterThanOrEqual(32);
  }
}

async function shot(page: Page, target: Locator, name: string) {
  await test.info().attach(`${name} (${test.info().project.name})`, { body: await target.screenshot(), contentType: 'image/png' });
}

const guestUrl = (q = '') => `/${LOCALE}/guest/bookings/${encodeURIComponent(tb.bookingNumber)}?token=${token}${q}`;

// ── Booking page ────────────────────────────────────────────────────────────
test('booking page: every payments button works and matches the other buttons', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  await expect(box).toBeVisible({ timeout: 30_000 });
  await expect(box).toContainText('No payment requests');

  await box.getByTestId('payments-request-first').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  const first = box.locator('[data-testid="payment-row"][data-kind="first"]');
  await expect(first).toHaveAttribute('data-status', 'requested', { timeout: 20_000 });
  await expect(box.getByTestId('payments-open-total')).toBeVisible();

  // Custom request (cash, so no e-mail): the form opens, fits, sends.
  await box.getByTestId('payments-custom-toggle').click();
  const form = box.getByTestId('payments-custom-form');
  await expect(form).toBeVisible();
  await fitsWidth(page, form.locator('label, button'));
  await shot(page, box, 'booking payments – custom form');
  await form.getByTestId('custom-amount').fill('25');
  await form.getByTestId('custom-method').selectOption('cash');
  await form.getByTestId('custom-send').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  const cash = box.locator('[data-testid="payment-row"][data-kind="custom"]');
  await expect(cash).toHaveCount(1, { timeout: 20_000 });
  await expect(cash.getByTestId('payment-received')).toHaveText(/cash/i);
  await expect(cash.getByTestId('payment-remind')).toHaveCount(0); // no reminder e-mail for cash

  // The custom toggle closes again.
  await box.getByTestId('payments-custom-toggle').click();
  await box.getByTestId('payments-custom-toggle').click();
  await expect(form).toHaveCount(0);

  // Received form: opens with the open amount, fits, closes without saving.
  await first.getByTestId('payment-received').click();
  await expect(box.getByTestId('payment-amount')).toHaveValue('500');
  await fitsWidth(page, first.locator('label, button'));
  await first.getByRole('button', { name: 'Close' }).click();
  await expect(box.getByTestId('payment-amount')).toHaveCount(0);

  // Edit form: due date field too; closes without saving. Usability PR 4: under the row's More.
  await openPaymentMore(first);
  await first.getByTestId('payment-edit').click();
  await expect(box.getByTestId('payment-due')).toBeVisible();
  await fitsWidth(page, first.locator('label, button'));
  await first.getByRole('button', { name: 'Close' }).click();

  // Reminder: the button answers (the test booking has no guest e-mail, so nothing is delivered).
  await openPaymentMore(first);
  await first.getByTestId('payment-remind').click();
  await page.getByTestId('confirm-ok').click(); // Kevin 2026-12-28: every guest e-mail is confirmed first
  await expect(box.getByTestId('payments-msg')).toHaveText('Reminder sent.', { timeout: 15_000 });
  // Kevin 2026-12-28: each request says what went to the guest; 'Cancel request' is 'Withdraw request'.
  // Usability PR 4: the e-mail list folds to one line.
  await openPaymentEmails(first);
  await expect(first.getByTestId('payment-sent')).toBeVisible();
  await expect(first.getByTestId('payment-sent')).toContainText(/e-mailed/i);
  await openPaymentMore(first);
  await expect(first.getByTestId('payment-cancel')).toHaveText('Withdraw request');

  // Balance on demand appears once a first request exists.
  await expect(box.getByTestId('payments-request-balance')).toBeVisible();

  await noSideScroll(page);
  await fitsWidth(page, box.locator('button, label.btn, strong, span'));
  const ref = page.getByTestId('agreed-price-save');
  await expect(ref).toBeVisible();
  // The e-mail 'View' / 'Preview' links are text links (inherit the line's size), not buttons.
  await sameButtonLook(box.locator('button:not([data-testid^="payment-email-view-"]):not([data-testid="payment-emails-toggle"])'), ref);
  await shot(page, box, 'booking payments');
});

// Kevin 2026-12-29: each payment says what was e-mailed (or why not), that reminders are a button, when
// the automatic balance request goes out, and "Preview e-mail" shows the request and the reminder.
test('booking page: payment e-mails explained, automatic balance date shown, e-mail preview', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  const first = box.locator('[data-testid="payment-row"][data-kind="first"]');
  await expect(first).toHaveAttribute('data-status', 'requested', { timeout: 30_000 });
  // The test booking has no e-mail address (yet). Usability PR 4: the e-mail lists fold; open them.
  await openPaymentEmails(first);
  await openPaymentEmails(box.locator('[data-testid="payment-row"][data-kind="custom"]'));
  await expect(first.getByTestId('payment-sent')).toContainText('the booking has no e-mail address');
  await expect(first.getByTestId('payment-email-reminder')).toContainText('CamperFlow never sends reminders by itself');
  // Each e-mail says whether CamperFlow sends it by itself or you do.
  await expect(first.getByTestId('payment-sent').getByTestId('email-kind')).toHaveCount(0); // not sent: the reason says why
  await expect(first.getByTestId('payment-email-reminder').getByTestId('email-kind')).toHaveText('You send it');
  await expect(box.locator('[data-testid="payment-row"][data-kind="custom"]').getByTestId('payment-sent')).toContainText('Cash: not e-mailed');

  // Automatic balance is on (beforeAll) and the first payment is unpaid: the date and the condition.
  const planned = box.getByTestId('payments-planned');
  await expect(planned).toHaveAttribute('data-auto', '1', { timeout: 20_000 });
  await expect(planned.getByTestId('email-kind')).toHaveText('Goes automatically');
  await expect(planned).toContainText('automatically on the morning of');
  await expect(planned).toContainText('Only if the payment above is paid by then');
  await expect(planned).toContainText('no e-mail address yet');

  // Deposit by transfer (Kevin 2026-12-29): its own e-mail, close to pickup, not with the balance.
  expect((await db.from('company_settings').update({ deposit_method: 'transfer', deposit_due_days: 7, payment_first_due_days: 3 }).eq('id', DEMO_COMPANY_ID)).error).toBeNull();
  try {
    await page.reload();
    const dep = box.getByTestId('payments-planned-deposit');
    await expect(dep).toHaveAttribute('data-auto', '1', { timeout: 30_000 });
    await expect(dep).toContainText('on its own e-mail');
    // The first payment above is unpaid: the deposit waits for it (Kevin 2026-12-29).
    await expect(dep).toContainText('It waits until the first payment is paid');
    await expect(dep.getByTestId('email-kind')).toHaveText('Goes automatically');
    const { data: b } = await db.from('bookings').select('pickup_at').eq('id', tb.bookingId).single();
    const pickup = new Date(String(b!.pickup_at));
    const day = (n: number) => new Date(Date.UTC(pickup.getUTCFullYear(), pickup.getUTCMonth(), pickup.getUTCDate() - n, 12))
      .toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
    await expect(dep).toContainText(`morning of ${day(10)}`); // 7 + 3 days before pickup
    await expect(dep).toContainText(`due ${day(7)}`);
    await expect(box.getByTestId('payments-planned')).not.toContainText('deposit');
  } finally {
    await db.from('company_settings').update({ deposit_method: 'handover' }).eq('id', DEMO_COMPANY_ID);
  }
  await page.reload();
  await expect(first).toHaveAttribute('data-status', 'requested', { timeout: 30_000 });
  await openPaymentEmails(first);

  // Each e-mail line has its own link: the request, then the reminder; nothing is sent.
  await expect(first.getByTestId('payment-emails')).toContainText('E-mails to the guest');
  await first.getByTestId('payment-email-view-request').click();
  const dialog = page.getByTestId('payment-preview-dialog');
  await expect(dialog).toHaveAttribute('data-type', 'request');
  await expect(dialog.getByTestId('payment-preview-subject')).toContainText(await first.getAttribute('data-number') as string, { timeout: 20_000 });
  await expect(dialog.getByTestId('payment-preview-text')).not.toBeEmpty();
  await fitsWidth(page, dialog.locator('button, strong, pre'));
  await shot(page, dialog, 'booking payments – e-mail preview');
  await dialog.getByTestId('payment-preview-close').click();
  await expect(dialog).toHaveCount(0);
  await first.getByTestId('payment-email-view-reminder').click();
  // The preview is in the guest's language (Demo B writes Slovak), so check the type and the booking
  // number (a reminder's subject names the booking, not the payment).
  await expect(dialog).toHaveAttribute('data-type', 'reminder');
  await expect(dialog.getByTestId('payment-preview-subject')).toContainText(tb.bookingNumber, { timeout: 20_000 });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  const { data } = await db.from('booking_payments').select('reminder_count').eq('booking_id', tb.bookingId).eq('kind', 'first').single();
  expect(data?.reminder_count ?? 0).toBeLessThanOrEqual(1); // the earlier test's one reminder; the preview sent none
});

// Kevin 2026-12-29: the tax invoice says why it's there; upload and "I sent it myself" are a choice;
// the upload asks whether to e-mail the guest (ticked by default) and says what happened.
test('booking page: tax invoice explains itself, and e-mailing the uploaded PDF is a tick', async ({ page }) => {
  // A guest address so the tick shows (Resend's test inbox; the tick is turned off, so nothing is sent).
  expect((await db.from('bookings').update({ customer_email: 'delivered@resend.dev' }).eq('id', tb.bookingId).eq('company_id', DEMO_COMPANY_ID)).error).toBeNull();
  await page.goto(`/${LOCALE}/staff/bookings/${tb.bookingId}`);
  const box = page.getByTestId('booking-payments');
  const cash = box.locator('[data-testid="payment-row"][data-kind="custom"]');
  await expect(cash).toHaveCount(1, { timeout: 30_000 });
  await cash.getByTestId('payment-received').click();
  await box.getByTestId('payment-save').click();
  await expect(cash).toHaveAttribute('data-status', 'paid', { timeout: 20_000 });
  // The payment confirmation e-mail went automatically when it was marked received.
  await openPaymentEmails(cash);
  const thanks = cash.getByTestId('payment-email-received');
  await expect(thanks).toHaveAttribute('data-state', 'auto');
  await expect(thanks.getByTestId('email-kind')).toHaveText('Sent automatically');
  await thanks.getByTestId('payment-email-view-received').click();
  // The preview is in the guest's language (Demo B guests are Slovak).
  await expect(page.getByTestId('payment-preview-dialog')).toHaveAttribute('data-type', 'received');
  await expect(page.getByTestId('payment-preview-dialog').getByTestId('payment-preview-subject')).toContainText(/Payment received|Platba prijatá/, { timeout: 20_000 });
  await page.getByTestId('payment-preview-close').click();

  const inv = cash.getByTestId('payment-invoice');
  await expect(inv.getByTestId('payment-invoice-why')).toContainText("CamperFlow doesn't issue it");
  await expect(inv.getByTestId('payment-invoice-sent')).toHaveText('I sent it myself');
  await inv.getByTestId('payment-invoice-input').setInputFiles({ name: 'invoice-e2e.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4\n%%EOF\n') });
  const panel = inv.getByTestId('payment-invoice-panel');
  await expect(panel.getByTestId('payment-invoice-file')).toContainText('invoice-e2e.pdf');
  const tick = panel.getByTestId('payment-invoice-email');
  await expect(tick).toBeChecked(); // on by default
  await expect(panel).toContainText('delivered@resend.dev');
  await fitsWidth(page, panel.locator('label, button, span'));
  await shot(page, cash, 'booking payments – tax invoice upload');
  await tick.uncheck();
  await panel.getByTestId('payment-invoice-save').click();
  await expect(box.getByTestId('payments-msg')).toHaveText('Tax invoice saved with the booking (not e-mailed).', { timeout: 20_000 });
  const { data } = await db.from('booking_payments').select('invoice_status, invoice_path').eq('booking_id', tb.bookingId).eq('kind', 'custom').single();
  expect(data?.invoice_status).toBe('sent');
  expect(data?.invoice_path).toContain('tax-invoice-');
  await expect(cash.getByTestId('payment-invoice')).toHaveCount(0);
  // The e-mail list says it was saved and not e-mailed, with the PDF.
  const line = cash.getByTestId('payment-email-invoice');
  await expect(line).toHaveAttribute('data-state', 'saved');
  await expect(line).toContainText('not e-mailed');
  await expect(line.getByTestId('payment-invoice-pdf')).toBeVisible();
  await expect(line.getByTestId('payment-email-view-invoice')).toHaveCount(0);
  if (data?.invoice_path) await db.storage.from('booking-documents').remove([data.invoice_path as string]);
});

// ── Guest page ──────────────────────────────────────────────────────────────
test('guest page: payments section fits the screen, matches the other sections, card messages show', async ({ page }) => {
  await page.goto(guestUrl());
  const gp = page.getByTestId('guest-payments');
  await expect(gp).toBeVisible({ timeout: 30_000 });
  await expect(gp.getByTestId('guest-payment-row')).toHaveCount(2);
  // Due dates read as dates in the guest's language (en-GB here), never as raw ISO dates.
  for (const st of await gp.getByTestId('guest-payment-status').all()) {
    const due = ((await st.getAttribute('data-due')) ?? '').slice(0, 10);
    if (!due) continue;
    const text = (await st.textContent()) ?? '';
    expect(text).not.toContain(due);
    if (/due/.test(text)) expect(text).toContain(new Date(`${due}T12:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }));
  }
  await expect(gp.getByTestId('guest-iban')).toContainText('SK31 1200');
  await expect(gp.getByTestId('guest-pay-qr').locator('svg')).toBeVisible();
  await expect(gp.getByTestId('guest-pay-card')).toHaveCount(0); // card is off for this test
  await expect(gp.getByTestId('guest-deposit-note')).toBeVisible();

  // Same heading look as the other guest sections.
  const otherH2 = page.locator('.gbooking-sp h2').filter({ hasText: 'Booking Information' }).first();
  await expect(otherH2).toBeVisible();
  const h2 = gp.locator('h2').first();
  expect(await style(h2, 'font-size')).toBe(await style(otherH2, 'font-size'));
  expect(await style(h2, 'border-bottom-style')).toBe(await style(otherH2, 'border-bottom-style'));

  await noSideScroll(page);
  await fitsWidth(page, gp.locator('[data-testid="guest-payment-row"], [data-testid="guest-bank"] span, [data-testid="guest-pay-qr"]'));
  await shot(page, gp, 'guest payments');

  // The card button's target: without a connected Stripe account it sends the guest back with a message.
  const pay = await db.from('booking_payments').select('id').eq('booking_id', tb.bookingId).eq('kind', 'first').single();
  const res = await page.request.post('/api/guest/payments/card', {
    form: { code: tb.bookingNumber, token, payment: pay.data!.id as string, locale: LOCALE }, maxRedirects: 0,
  });
  expect(res.status()).toBe(303);
  expect(res.headers()['location']).toContain('card=unavailable');

  for (const [q, id] of [['&card=unavailable', 'guest-card-unavailable'], ['&card=cancelled', 'guest-card-cancelled']] as const) {
    await page.goto(guestUrl(q));
    await expect(page.getByTestId(id)).toBeVisible({ timeout: 30_000 });
  }
  await shot(page, page.getByTestId('guest-payments'), 'guest payments – card message');
});

// ── Company → Payments ──────────────────────────────────────────────────────
test('company settings: payments section links, Enter key, card switch and layout', async ({ page }) => {
  await page.addInitScript(() => { try { localStorage.setItem('camperflow:install-dismissed', '1'); } catch {} });
  await page.goto(`/${LOCALE}/staff/company#payments`);
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true', { timeout: 60_000 });
  const s = page.getByTestId('payment-settings');
  await expect(s).toHaveAttribute('data-loaded', 'true', { timeout: 30_000 });
  await expect(s.getByTestId('pay-iban')).toHaveValue(IBAN);

  // Heading like the Reminders heading below it; no Save of its own: the page's one Save saves it.
  const remindersH2 = page.locator('#reminders h2').first();
  expect(await style(s.locator('h2').first(), 'font-size')).toBe(await style(remindersH2, 'font-size'));
  const saveBar = page.getByTestId('company-save-bar').locator('button[type="submit"]');
  await expect(saveBar).toBeVisible();
  await expect(s.getByTestId('pay-save')).toHaveCount(0);

  // Enter in a payment field saves through the page's one Save; the page stays on this tab.
  await s.getByTestId('pay-first-due').fill('4');
  await s.getByTestId('pay-first-due').press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  await s.getByTestId('pay-first-due').fill('3');
  await s.getByTestId('pay-first-due').press('Enter');
  await expect(s.getByTestId('pay-msg')).toHaveText(/Saved/, { timeout: 15_000 });
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true');

  // Card switch (not saved): the staff-only cost warning and the Stripe button appear; the button is not pressed.
  await expect(s.getByTestId('pay-card-warning')).toBeVisible();
  await s.getByTestId('pay-card-enabled').check();
  await expect(s.getByTestId('pay-card-scope')).toBeVisible();
  await expect(s.getByTestId('pay-connect')).toHaveAttribute('data-status', /none|pending/);
  await expect(s.getByTestId('pay-connect-start')).toBeVisible();
  await sameButtonLook(s.getByTestId('pay-connect-start'), saveBar);

  await noSideScroll(page);
  await fitsWidth(page, s.locator('input, select, button, [data-testid="pay-card-warning"]'));
  await shot(page, s, 'company payments');
  await s.getByTestId('pay-card-enabled').uncheck();

  // "Change in Reminders" jumps to the Reminders section on the same tab.
  await s.getByTestId('pay-balance-note').getByRole('link').click();
  await expect(page.locator('#reminders')).toBeInViewport({ timeout: 10_000 });
  await expect(page.getByTestId('company-tab-payments')).toHaveAttribute('aria-selected', 'true');
  const v = await db.from('company_settings').select('payment_card_enabled').eq('id', DEMO_COMPANY_ID).single();
  expect(v.data!.payment_card_enabled).toBe(false);
});

// ── Reports ─────────────────────────────────────────────────────────────────
test('reports: export and bank import buttons work and the section matches the Earnings sections', async ({ page }) => {
  await page.goto(`/${LOCALE}/staff/reports`);
  const tools = page.getByTestId('payments-tools');
  await expect(tools).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('earnings-report')).toHaveAttribute('data-state', 'ready', { timeout: 60_000 });

  const earningsH2 = page.locator('[data-testid="earnings-report"] section h2').first();
  if (await earningsH2.count()) expect(await style(tools.locator('h2').first(), 'font-size')).toBe(await style(earningsH2, 'font-size'));

  const month = new Date().toISOString().slice(0, 7);
  await tools.getByTestId('payments-export-month').fill(month);
  const [dl] = await Promise.all([page.waitForEvent('download'), tools.getByTestId('payments-export').click()]);
  expect(dl.suggestedFilename()).toBe(`payments-${month}.csv`);

  // Bank import: a statement line with this booking's pro forma number is matched and confirmed.
  const pay = await db.from('booking_payments').select('id, number').eq('booking_id', tb.bookingId).eq('kind', 'first').single();
  const today = new Date().toISOString().slice(0, 10);
  const csv = `Date;Amount;Currency;Reference\n${today};500,00;EUR;${pay.data!.number}\n${today};12,00;EUR;no reference\n`;
  await tools.getByTestId('bank-import-file').setInputFiles({ name: 'statement.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  const matches = tools.getByTestId('bank-matches');
  await expect(matches).toBeVisible({ timeout: 15_000 });
  await expect(matches.locator('[data-testid="bank-match"][data-matched="1"]')).toHaveCount(1);
  await expect(matches.locator('[data-testid="bank-match"][data-matched="0"]')).toHaveCount(1);
  await noSideScroll(page);
  await fitsWidth(page, matches.locator('label, button'));
  await sameButtonLook(tools.locator('button'), tools.getByTestId('bank-confirm'));
  await shot(page, tools, 'reports payments tools');

  await tools.getByTestId('bank-confirm').click();
  await expect(tools.getByTestId('payments-tools-msg')).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => (await db.from('booking_payments').select('status').eq('id', pay.data!.id).single()).data?.status, { timeout: 15_000 }).toBe('paid');
});
