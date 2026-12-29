import { depositForCountry } from '@/lib/payments/country'
import type { SupabaseClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import { getTranslations } from 'next-intl/server'
import { emailClient } from '@/lib/email/send'
import { formatMoney } from '@/lib/booking/pricing'
import { loadEarnings } from '@/lib/finance/bookingTotal'
import { TERMS_COLUMNS, depositRequestDay, dueBeforePickup, nextPayments, openAmount, termsFrom, type PaymentKind, type PaymentTerms } from './terms'
import { formatIban, paymentQrPayload } from './qr'
import { loadGuestMessageSetting } from '@/lib/guestMessages/settings'
import { blockToken, renderParts, type EmailParts, type OwnTemplate, type TemplateValues } from '@/lib/guestMessages/templates'
import { billedToLines, type BillingRenter } from '@/lib/payments/billedTo'

// Guest payments part 1 (migration 161): everything the staff payment routes share. Runs with the
// staff member's session: reads are under RLS (own company), changes go through the 161 functions
// (create_payment_request / update_payment), which check the caller's company. E-mails never undo
// a change: a failed send is reported, not fatal.

export interface PaymentRow {
  id: string; company_id: string; booking_id: string; number: string; kind: PaymentKind; method: 'transfer' | 'cash' | 'card'
  amount: number; currency: string; due_date: string | null; status: string; paid_amount: number
  invoice_status: string; invoice_path: string | null; refund_status: string | null; refunded_amount?: number | null; emailed_at: string | null
}

export interface PaymentContext {
  companyId: string
  booking: { id: string; booking_number: string; status: string; pickup_at: string | null; customer_name: string | null; customer_email: string | null; guest_access_token: string | null; vehicle_id: string | null; free_stay?: boolean; free_stay_deposit?: boolean }
  settings: Record<string, unknown>
  terms: PaymentTerms
  total: number | null
  today: string
  pickupDate: string | null
  locale: string
  companyName: string
  replyTo: string | null
  invoiceEmail: string | null
  vanDeposit: number | null
  payments: PaymentRow[]
  /** Renter details for the "Billed to" block (booking_renters); absent in older callers. */
  billing?: BillingRenter | null
}

const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']
const num = (v: unknown) => Number(v ?? 0)
/** YYYY-MM-DD of an instant in the company's time zone (the server runs in UTC). */
const companyDay = (iso: string, tz: unknown) => {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: typeof tz === 'string' && tz ? tz : 'UTC' }) } catch { return iso.slice(0, 10) }
}
export const toPayment = (r: Record<string, unknown>): PaymentRow => ({ ...(r as unknown as PaymentRow), amount: num(r.amount), paid_amount: num(r.paid_amount), refunded_amount: r.refunded_amount == null ? null : num(r.refunded_amount) })

export async function loadPaymentContext(supabase: SupabaseClient, bookingId: string): Promise<PaymentContext | null> {
  const { data: b } = await supabase.from('bookings')
    .select('id, company_id, booking_number, status, pickup_at, customer_name, customer_email, guest_access_token, vehicle_id, free_stay, free_stay_deposit')
    .eq('id', bookingId).maybeSingle()
  if (!b) return null
  const companyId = b.company_id as string
  const [{ data: settings }, { data: company }, { data: van }, { data: pays }, { data: req }, { data: renter }, earnings] = await Promise.all([
    supabase.from('company_settings').select(`${TERMS_COLUMNS}, company_timezone, default_guest_language`).eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', companyId).maybeSingle(),
    b.vehicle_id ? supabase.from('vehicles').select('deposit_amount').eq('id', b.vehicle_id).eq('company_id', companyId).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('booking_payments').select('*').eq('booking_id', bookingId).eq('company_id', companyId).order('created_at'),
    supabase.from('booking_requests').select('locale').eq('booking_id', bookingId).eq('company_id', companyId).maybeSingle(),
    supabase.from('booking_renters').select('email, country, renter_type, full_name, street, postal_code, city, company_name, company_ico, company_dic, company_ic_dph').eq('booking_id', bookingId).eq('company_id', companyId).maybeSingle(),
    loadEarnings(supabase, companyId, '', '', bookingId).catch(() => null),
  ])
  const s = (settings ?? {}) as Record<string, unknown>
  const row = earnings?.rows.find((r) => r.id === bookingId)
  // Audit 2026-12-27: staff-made and imported bookings have no request: the company's guest language
  // (as the pickup reminder does), then English.
  const locale = LOCALES.includes(String(req?.locale ?? '')) ? String(req!.locale)
    : LOCALES.includes(String(s.default_guest_language ?? '')) ? String(s.default_guest_language) : 'en'
  const companyName = String(s.name ?? '').trim() || String(company?.name ?? '')
  const replyTo = String(s.widget_request_email ?? '').trim() || (company?.email as string | null) || null
  return {
    companyId,
    booking: { ...(b as PaymentContext['booking']), customer_email: (renter?.email as string | null) || (b.customer_email as string | null) },
    settings: s,
    terms: termsFrom(s),
    total: row?.amount ?? null,
    today: earnings?.today ?? companyDay(new Date().toISOString(), s.company_timezone),
    pickupDate: row?.pickupDate ?? (b.pickup_at ? companyDay(String(b.pickup_at), s.company_timezone) : null),
    locale,
    companyName,
    replyTo,
    invoiceEmail: String(s.payment_invoice_email ?? '').trim() || replyTo,
    vanDeposit: depositForCountry(
      van && (van as { deposit_amount?: unknown }).deposit_amount != null ? num((van as { deposit_amount: unknown }).deposit_amount) : termsFrom(s).depositAmount,
      s.deposit_foreign_amount == null ? null : num(s.deposit_foreign_amount),
      Array.isArray(s.deposit_home_countries) ? (s.deposit_home_countries as string[]) : [],
      (renter?.country as string | null | undefined) ?? null),
    payments: ((pays ?? []) as Record<string, unknown>[]).map(toPayment),
    billing: (renter as BillingRenter | null) ?? null,
  }
}

/** Create one payment request through the database (numbering, company check). */
export async function createRequest(supabase: SupabaseClient, bookingId: string, kind: PaymentKind, amount: number, dueDate: string | null, method?: string | null, note?: string | null) {
  const { data, error } = await supabase.rpc('create_payment_request', {
    p_booking_id: bookingId, p_kind: kind, p_amount: amount, p_due_date: dueDate, p_method: method ?? null, p_note: note ?? null,
  })
  if (error) return { ok: false as const, error: error.message }
  return { ok: true as const, payment: toPayment(data as Record<string, unknown>) }
}

/**
 * The next request(s) by the company's terms (approval: first / full + an early deposit;
 * balance: the rest + the deposit), created and e-mailed. Nothing when payments are off.
 */
/** opts.system: called without a signed-in user (the Stripe webhook, service role): the requests go
 *  through payment_system_create and are e-mailed as the system, like the payments cron (audit
 *  2026-12-27: create_payment_request needs a staff login, so the webhook's follow-up never ran). */
export async function requestNext(supabase: SupabaseClient, bookingId: string, stage: 'approval' | 'balance', origin: string, opts: { system?: boolean } = {}) {
  const ctx = await loadPaymentContext(supabase, bookingId)
  if (!ctx) return { ok: false as const, error: 'not_found', created: [] as PaymentRow[] }
  if (!ctx.terms.enabled) return { ok: true as const, created: [] as PaymentRow[], skipped: 'off' }
  if (ctx.terms.ownInvoice) return { ok: true as const, created: [] as PaymentRow[], skipped: 'own_invoice' }
  if (!ctx.pickupDate) return { ok: false as const, error: 'no_pickup', created: [] as PaymentRow[] }
  const plan = nextPayments({
    terms: ctx.terms, total: ctx.total, today: ctx.today, pickup: ctx.pickupDate, stage,
    existing: ctx.payments.map((p) => ({ kind: p.kind, amount: p.amount, status: p.status })),
    // Free stay (migration 179): nothing to pay; the deposit only when asked for on the booking.
    depositAmount: ctx.booking.free_stay ? (ctx.booking.free_stay_deposit ? ctx.vanDeposit : 0) : ctx.vanDeposit,
  })
  if (ctx.booking.free_stay && !plan.length) return { ok: true as const, created: [] as PaymentRow[], skipped: 'free_stay' }
  if (ctx.total == null && !plan.length) return { ok: false as const, error: 'no_price', created: [] as PaymentRow[] }
  const created: PaymentRow[] = []
  for (const p of plan) {
    if (opts.system) {
      const { data, error } = await supabase.rpc('payment_system_create', {
        p_company_id: ctx.companyId, p_booking_id: bookingId, p_kind: p.kind, p_amount: p.amount, p_due_date: p.dueDate, p_method: null,
      })
      if (error) return { ok: false as const, error: error.message, created }
      created.push(toPayment(data as Record<string, unknown>))
      continue
    }
    const res = await createRequest(supabase, bookingId, p.kind, p.amount, p.dueDate)
    if (!res.ok) return { ok: false as const, error: res.error, created }
    created.push(res.payment)
  }
  // One e-mail: the newest request lists every request still open (one total, one QR code).
  // emailed: false when the payment request e-mail is switched off or the booking has no e-mail.
  let emailed = false
  if (created.length) {
    const last = created[created.length - 1]
    const fresh = (await loadPaymentContext(supabase, bookingId)) ?? ctx
    emailed = await emailPaymentRequest(supabase, fresh, fresh.payments.find((x) => x.id === last.id) ?? last, origin, opts.system ? { system: true } : undefined)
  }
  return { ok: true as const, created, emailed }
}

export const guestPortalUrl = (origin: string, locale: string, code: string, token: string | null) =>
  `${origin}/${locale}/guest/bookings/${encodeURIComponent(code)}${token ? `?token=${encodeURIComponent(token)}` : ''}`

const send = async (payload: Parameters<ReturnType<typeof emailClient>['emails']['send']>[0], companyId?: string) => {
  try {
    const r = await emailClient(companyId).emails.send(payload)
    if (r.error) { console.error('[payments] email failed', r.error); return false }
    return true
  } catch (e) { console.error('[payments] email failed', e); return false }
}

/**
 * The payment request (pro forma) to the guest, with the payment QR code attached. Every other
 * request of the booking that is still open (e.g. a late first payment when the balance goes out)
 * is listed too, with one total, one QR code and one reference naming all of them.
 * `reminder`: a manager's "send reminder". `system`: sent by the nightly job (service role).
 */
type Tr = (key: string, values?: Record<string, string | number>) => string

/**
 * Guest messages page (2026-12-21): the payment request e-mail's subject and text, without sending.
 * emailPaymentRequest sends exactly this; the staff preview shows it.
 */
export function paymentRequestParts(
  t: Tr, ctx: PaymentContext, p: PaymentRow, origin: string, opts: { reminder?: boolean } = {},
): { parts: EmailParts; qr: string | null; all: PaymentRow[] } {
  const money = (n: number) => formatMoney(n, p.currency, ctx.locale)
  const iban = String(ctx.settings.payment_iban ?? '')
  const bic = String(ctx.settings.payment_bic ?? '')
  const name = String(ctx.settings.payment_account_name ?? '').trim() || ctx.companyName
  const others = ctx.payments.filter((o) => o.id !== p.id && (o.status === 'requested' || o.status === 'partly_paid')
    && o.method === p.method && o.currency === p.currency && openAmount(o) > 0)
  const all = [...others, p]
  const total = Math.round(all.reduce((a, o) => a + openAmount(o), 0) * 100) / 100
  const reference = `${ctx.booking.booking_number} ${all.map((o) => o.number).join(' ')}`
  const qr = p.method === 'transfer' ? paymentQrPayload({ iban, bic, name, amount: total, currency: p.currency, reference }) : null
  const deposit = ctx.terms.depositMethod === 'handover' ? (ctx.vanDeposit ?? ctx.terms.depositAmount) : null
  const today = ctx.today
  const join = (xs: (string | null)[]) => xs.filter((l): l is string => l !== null).join('\n')
  const list = join([
    ...all.map((o) => `${o.number} · ${t(`kind.${o.kind}`)} · ${money(openAmount(o))}${o.due_date ? ` · ${t('due')} ${o.due_date}` : ''}${o.due_date && o.due_date < today ? ` (${t('overdue')})` : ''}`),
    all.length > 1 ? `${t('total')}: ${money(total)}` : null,
  ])
  // Whole-e-mail editor (211, PR 2): the request's opening line depends on the payment's kind, so
  // it is part of the locked payment list; the reminder's opening line is the company's to rewrite.
  // Billed to (2026-12-23): inside the locked payment list, so companies' own e-mail texts keep it.
  const billing = billedToLines(ctx.billing, ctx.booking.customer_name, { ico: t('billing.ico'), dic: t('billing.dic'), icDph: t('billing.icDph') })
  const listWithBilling = billing ? `${list}\n\n${t('billing.title')}\n${billing.join('\n')}` : list
  const blocks = {
    payments: opts.reminder ? listWithBilling : `${t(`intro.${p.kind}`, { company: ctx.companyName, booking: ctx.booking.booking_number })}\n\n${listWithBilling}`,
    bank: p.method === 'cash' ? t('cash') : join([
      t('bankTitle'), `${t('accountName')}: ${name}`, `IBAN: ${formatIban(iban)}`, bic ? `BIC: ${bic}` : null,
      `${t('amount')}: ${money(total)}`, `${t('reference')}: ${reference}`, qr ? t('qr') : null,
    ]),
    notes: join([p.kind === 'deposit' && all.length === 1 ? t('depositNote') : ctx.terms.ownInvoice ? null : t('invoiceFollows'),
      deposit ? t('depositAtHandover', { amount: money(deposit) }) : null]),
    portal: `${t('portal')}: ${guestPortalUrl(origin, ctx.locale, ctx.booking.booking_number, ctx.booking.guest_access_token)}`,
  }
  const body = [
    t('greeting', { name: '{customer_name}' }),
    opts.reminder ? t('reminderIntro', { booking: '{booking_code}' }) : null,
    blockToken('payments'), blockToken('bank'), blockToken('notes'), blockToken('portal'), '{company_name}',
  ].filter((l): l is string => l !== null).join('\n\n')
  const subject = opts.reminder ? t('reminderSubject', { company: '{company_name}', booking: '{booking_code}' }) : t('subject', { number: '{payment_number}', company: '{company_name}' })
  return { parts: { key: opts.reminder ? 'payment_reminder' : 'payment_request', locale: ctx.locale, subject, body, values: paymentValues(ctx, p), blocks }, qr, all }
}

/**
 * Guest messages page (2026-12-21): the payment request e-mail's subject and text, without sending.
 * emailPaymentRequest sends exactly this; the staff preview shows it.
 */
export function paymentRequestMail(
  t: Tr, ctx: PaymentContext, p: PaymentRow, origin: string, opts: { reminder?: boolean } = {}, own?: OwnTemplate,
): { subject: string; text: string; qr: string | null; all: PaymentRow[] } {
  const { parts, qr, all } = paymentRequestParts(t, ctx, p, origin, opts)
  return { ...renderParts(parts, own), qr, all }
}

/** Placeholders for the company's own text (Guest messages, 203 / 211). */
const paymentValues = (ctx: PaymentContext, p: PaymentRow): TemplateValues => ({
  customer_name: ctx.booking.customer_name, booking_code: ctx.booking.booking_number, company_name: ctx.companyName, pickup_date: ctx.pickupDate,
  payment_number: p.number,
})
const ownOf = (s: { subject?: string | null; body?: string | null; text: string | null }): OwnTemplate => ({ subject: s.subject, body: s.body, text: s.text })

export async function emailPaymentRequest(
  supabase: SupabaseClient, ctx: PaymentContext, p: PaymentRow, origin: string,
  opts: { reminder?: boolean; system?: boolean } = {},
): Promise<boolean> {
  const to = ctx.booking.customer_email
  if (!to) return false
  // Guest messages (203): the reminder is a button, always sent; the request itself can be switched off.
  const setting = await loadGuestMessageSetting(supabase, ctx.companyId, opts.reminder ? 'payment_reminder' : 'payment_request', ctx.locale)
  if (!opts.reminder && !setting.autoSend) return false
  const t = await getTranslations({ locale: ctx.locale, namespace: 'paymentEmail' })
  const { subject, text, qr, all } = paymentRequestMail(t, ctx, p, origin, opts, ownOf(setting))
  const attachments = qr ? [{ filename: `payment-${p.number}.png`, content: await QRCode.toBuffer(qr, { margin: 2, width: 360 }) }] : undefined
  const ok = await send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to,
    ...(ctx.replyTo ? { replyTo: ctx.replyTo } : {}),
    subject,
    text,
    ...(attachments ? { attachments } : {}),
  }, ctx.companyId)
  if (ok) {
    const action = opts.reminder ? 'reminded' : 'emailed'
    for (const o of opts.reminder ? all : [p]) {
      if (opts.system) await supabase.rpc('payment_system_mark', { p_payment_id: o.id, p_action: action })
      else await supabase.rpc('update_payment', { p_payment_id: o.id, p_action: action })
    }
  }
  return ok
}

/** The guest's "payment received" e-mail (sent by emailReceived; shown in the staff preview). */
export function paymentReceivedParts(t: Tr, ctx: PaymentContext, p: PaymentRow, received: number): EmailParts {
  const money = (n: number) => formatMoney(n, p.currency, ctx.locale)
  const paidInFull = p.status === 'paid'
  return {
    key: 'payment_received', locale: ctx.locale,
    subject: t('receivedSubject', { company: '{company_name}' }),
    body: [t('greeting', { name: '{customer_name}' }), blockToken('received'), blockToken('invoice'), '{company_name}'].join('\n\n'),
    values: paymentValues(ctx, p),
    blocks: {
      received: `${t('receivedIntro', { amount: money(received), number: p.number })}\n${paidInFull ? t(p.kind === 'deposit' ? 'receivedDeposit' : 'receivedSecured') : t('receivedPartly', { open: money(openAmount(p)) })}`,
      invoice: p.kind !== 'deposit' && !ctx.terms.ownInvoice ? t('invoiceFollows') : null,
    },
  }
}

/** The guest's "payment received" e-mail (sent by emailReceived; shown in the staff preview). */
export function paymentReceivedMail(t: Tr, ctx: PaymentContext, p: PaymentRow, received: number, own?: OwnTemplate): { subject: string; text: string } {
  return renderParts(paymentReceivedParts(t, ctx, p, received), own)
}

/** After "Received": thank the guest, and tell the company to issue the tax invoice (English, like other company e-mails). */
export async function emailReceived(ctx: PaymentContext, p: PaymentRow, received: number, origin: string, supabase?: SupabaseClient): Promise<{ guest: boolean; company: boolean }> {
  const t = await getTranslations({ locale: ctx.locale, namespace: 'paymentEmail' })
  const paidInFull = p.status === 'paid'
  const setting = supabase ? await loadGuestMessageSetting(supabase, ctx.companyId, 'payment_received', ctx.locale) : { autoSend: true, text: null }
  let guest = false
  if (ctx.booking.customer_email && setting.autoSend) {
    guest = await send({
      from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: ctx.booking.customer_email,
      ...(ctx.replyTo ? { replyTo: ctx.replyTo } : {}),
      ...paymentReceivedMail(t, ctx, p, received, ownOf(setting)),
    }, ctx.companyId)
  }
  let company = false
  if (p.kind !== 'deposit' && !ctx.terms.ownInvoice && ctx.invoiceEmail) {
    const en = (n: number) => formatMoney(n, p.currency, 'en')
    company = await send({
      from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: ctx.invoiceEmail,
      subject: `Payment received – please issue the tax invoice (${ctx.booking.booking_number}, ${p.number})`,
      text: [
        `${en(received)} was marked as received for booking ${ctx.booking.booking_number} (${ctx.booking.customer_name ?? 'guest'}).`,
        '',
        `Pro forma:   ${p.number} (${en(p.amount)}${paidInFull ? ', paid in full' : `, ${en(openAmount(p))} still open`})`,
        `Guest email: ${ctx.booking.customer_email ?? '—'}`,
        ...(() => {
          const bill = billedToLines(ctx.billing, ctx.booking.customer_name, { ico: 'IČO', dic: 'DIČ', icDph: 'IČ DPH' })
          return bill ? ['', 'Bill to:', ...bill.map((l) => `  ${l}`)] : []
        })(),
        '',
        'Please issue the tax invoice in your accounting software, referencing the pro forma, then mark it sent',
        'on the booking in CamperFlow (or upload the PDF there and CamperFlow e-mails it to the guest).',
        '',
        `Open the booking: ${origin}/en/staff/bookings/${ctx.booking.id}`,
      ].join('\n'),
    })
  }
  return { guest, company }
}

/** The guest's tax-invoice e-mail text (the PDF is attached by emailInvoice). */
export function invoiceParts(t: Tr, ctx: PaymentContext, p: PaymentRow): EmailParts {
  return {
    key: 'invoice', locale: ctx.locale,
    subject: t('invoiceSubject', { company: '{company_name}', booking: '{booking_code}' }),
    body: [t('greeting', { name: '{customer_name}' }), blockToken('invoice'), '{company_name}'].join('\n\n'),
    values: paymentValues(ctx, p),
    blocks: { invoice: t('invoiceIntro', { number: p.number }) },
  }
}

export function invoiceMail(t: Tr, ctx: PaymentContext, p: PaymentRow, own?: OwnTemplate): { subject: string; text: string } {
  return renderParts(invoiceParts(t, ctx, p), own)
}

/** The tax invoice PDF the company uploaded, to the guest. */
export async function emailInvoice(ctx: PaymentContext, p: PaymentRow, pdf: Buffer, filename: string, supabase?: SupabaseClient): Promise<boolean> {
  if (!ctx.booking.customer_email) return false
  const t = await getTranslations({ locale: ctx.locale, namespace: 'paymentEmail' })
  const setting = supabase ? await loadGuestMessageSetting(supabase, ctx.companyId, 'invoice', ctx.locale) : { autoSend: true, text: null }
  return send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: ctx.booking.customer_email,
    ...(ctx.replyTo ? { replyTo: ctx.replyTo } : {}),
    ...invoiceMail(t, ctx, p, ownOf(setting)),
    attachments: [{ filename, content: pdf }],
  }, ctx.companyId)
}

// ── What the booking page shows about payment e-mails (Kevin 2026-12-29) ─────────────────────
// Read with the staff session (RLS: own company only); nothing is sent or stored.

/** The morning job (vercel.json /api/cron/payments) runs at 07:00 UTC. */
export const AUTO_BALANCE_HOUR_UTC = 7

export interface PaymentEmailPlan {
  /** Where payment e-mails go (none = nothing can be e-mailed). */
  to: string | null
  /** The "payment request" e-mail is switched on in Guest messages. */
  requestEmailOn: boolean
  /** The automatic "payment received" thank-you e-mail is switched on. */
  receivedEmailOn: boolean
  /** The balance request CamperFlow sends by itself, if one is still to come. */
  balance:
    | { auto: true; date: string; withDeposit: boolean; ifPaid: boolean }
    | { auto: false }
    | null
  /** The transfer deposit request, on its own e-mail close to pickup (Kevin 2026-12-29). */
  deposit:
    | { auto: true; date: string; due: string; withBalance: boolean }
    | { auto: false; due: string }
    | null
}

export async function paymentEmailPlan(supabase: SupabaseClient, ctx: PaymentContext): Promise<PaymentEmailPlan> {
  const [setting, received] = await Promise.all([
    loadGuestMessageSetting(supabase, ctx.companyId, 'payment_request', ctx.locale),
    loadGuestMessageSetting(supabase, ctx.companyId, 'payment_received', ctx.locale),
  ])
  const to = ctx.booking.customer_email || null
  const t = ctx.terms
  let balance: PaymentEmailPlan['balance'] = null
  const live = ctx.payments.filter((p) => p.status !== 'cancelled' && p.kind !== 'deposit' && p.kind !== 'voucher')
  const upcoming = ctx.booking.status === 'confirmed' && !!ctx.pickupDate && ctx.pickupDate >= ctx.today && !ctx.booking.free_stay
  // Already inside a window: the next morning's run sends it.
  const onOrAfterTomorrow = (day: string) => (day > ctx.today ? day : addDaysIso(ctx.today, 1))
  let deposit: PaymentEmailPlan['deposit'] = null
  const depositAmount = ctx.vanDeposit ?? t.depositAmount
  if (t.enabled && !t.ownInvoice && upcoming && live.length && t.depositMethod === 'transfer' && depositAmount && depositAmount > 0
    && !ctx.payments.some((p) => p.kind === 'deposit' && p.status !== 'cancelled')) {
    const due = dueBeforePickup(addDaysIso(ctx.pickupDate!, -t.depositDueDays), ctx.today, ctx.pickupDate!)
    deposit = t.autoBalance ? { auto: true, date: onOrAfterTomorrow(depositRequestDay(t, ctx.pickupDate!)), due, withBalance: false } : { auto: false, due }
  }
  if (t.enabled && !t.ownInvoice && upcoming && live.length && !live.some((p) => p.kind === 'balance' || p.kind === 'full')) {
    if (!t.autoBalance) balance = { auto: false }
    else {
      const date = onOrAfterTomorrow(addDaysIso(ctx.pickupDate!, -t.balanceDueDays))
      // Same morning (or the deposit's day has already come): one e-mail for both.
      const together = deposit?.auto === true && deposit.date <= date
      if (together && deposit?.auto) deposit = { ...deposit, date, withBalance: true }
      balance = { auto: true, date, withDeposit: together, ifPaid: live.some((p) => p.status === 'requested' || p.status === 'partly_paid') }
    }
  }
  return { to, requestEmailOn: setting.autoSend, receivedEmailOn: received.autoSend, balance, deposit }
}

export type PaymentEmailType = 'request' | 'reminder' | 'invoice' | 'received'

/** A payment e-mail exactly as the guest gets it (request, reminder or tax invoice), built by the sending code. */
export async function paymentEmailPreview(
  supabase: SupabaseClient, ctx: PaymentContext, p: PaymentRow, origin: string, type: PaymentEmailType,
): Promise<{ subject: string; text: string; to: string | null }> {
  const key = type === 'reminder' ? 'payment_reminder' : type === 'invoice' ? 'invoice' : type === 'received' ? 'payment_received' : 'payment_request'
  const setting = await loadGuestMessageSetting(supabase, ctx.companyId, key, ctx.locale)
  const t = await getTranslations({ locale: ctx.locale, namespace: 'paymentEmail' })
  const { subject, text } = type === 'invoice'
    ? invoiceMail(t, ctx, p, ownOf(setting))
    : type === 'received'
      ? paymentReceivedMail(t, ctx, p, p.paid_amount, ownOf(setting))
    : paymentRequestMail(t, ctx, p, origin, { reminder: type === 'reminder' }, ownOf(setting))
  return { subject, text, to: ctx.booking.customer_email || null }
}

function addDaysIso(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}
