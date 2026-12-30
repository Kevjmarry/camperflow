// Guest payments, part 1 (migration 161): each company's payment terms, and which payment
// request comes next for a booking. Pure: no database, so it can be tested with any dates.
//
//   First payment: a % of the total, a fixed amount, or 100% ("full"). Due X days after approval.
//   Late bookings (pickup within final_payment_urgent_days) pay 100% at once.
//   Balance: the rest, due final_payment_due_days before pickup.
//   Deposit (by bank transfer only): due deposit_due_days before pickup; no tax invoice. Requested on
//   its own, first_due_days before it's due (Kevin 2026-12-29: not a month early with the balance).
//   A payment is always due before pickup: a due date on or after pickup moves to the day
//   before (or today, when that has passed too).

export type PaymentKind = 'first' | 'balance' | 'full' | 'deposit' | 'custom' | 'voucher'
export type PaymentMethod = 'transfer' | 'cash' | 'card' | 'voucher'
export type DepositMethod = 'none' | 'handover' | 'transfer'

export interface PaymentTerms {
  enabled: boolean
  firstKind: 'percent' | 'fixed' | 'full'
  firstValue: number
  firstDueDays: number
  balanceDueDays: number          // final_payment_due_days (default 30)
  payInFullDays: number | null    // final_payment_urgent_days; null = off
  defaultMethod: PaymentMethod
  ownInvoice: boolean
  depositMethod: DepositMethod
  depositAmount: number | null
  depositDueDays: number
  autoBalance: boolean            // 162: the nightly job sends the balance request
}

export const DEFAULT_TERMS: PaymentTerms = {
  enabled: false, firstKind: 'percent', firstValue: 50, firstDueDays: 3, balanceDueDays: 30, payInFullDays: null,
  defaultMethod: 'transfer', ownInvoice: false, depositMethod: 'none', depositAmount: null, depositDueDays: 7, autoBalance: true,
}

/** company_settings row → terms (missing / bad values fall back to the defaults). */
export function termsFrom(row: Record<string, unknown> | null | undefined): PaymentTerms {
  const r = row ?? {}
  const num = (v: unknown, d: number) => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : d }
  const urgent = num(r.final_payment_urgent_days, 0)
  return {
    enabled: r.payments_enabled === true,
    firstKind: r.payment_first_kind === 'fixed' || r.payment_first_kind === 'full' ? r.payment_first_kind : 'percent',
    firstValue: num(r.payment_first_value, 50),
    firstDueDays: num(r.payment_first_due_days, 3),
    balanceDueDays: num(r.final_payment_due_days, 30),
    payInFullDays: urgent > 0 ? Math.floor(urgent) : null,
    defaultMethod: r.payment_default_method === 'cash' ? 'cash' : 'transfer',
    ownInvoice: r.payment_own_invoice === true,
    depositMethod: r.deposit_method === 'handover' || r.deposit_method === 'transfer' ? r.deposit_method : 'none',
    depositAmount: r.deposit_amount == null ? null : num(r.deposit_amount, 0),
    depositDueDays: num(r.deposit_due_days, 7),
    autoBalance: r.payment_auto_balance !== false,
  }
}

export const TERMS_COLUMNS = 'payments_enabled, payment_first_kind, payment_first_value, payment_first_due_days, final_payment_due_days, final_payment_urgent_days, payment_default_method, payment_own_invoice, deposit_method, deposit_amount, deposit_due_days, deposit_home_countries, deposit_foreign_amount, payment_auto_balance, payment_iban, payment_bic, payment_account_name, payment_invoice_email, booking_currency, name, widget_request_email'

const DAY = 86_400_000
const toDate = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`)
export const addDays = (d: string, n: number) => new Date(toDate(d) + n * DAY).toISOString().slice(0, 10)
export const daysBetween = (from: string, to: string) => Math.round((toDate(to) - toDate(from)) / DAY)
export const round2 = (n: number) => Math.round(n * 100) / 100

/** Due date that is always before pickup (never earlier than today). */
export function dueBeforePickup(due: string, today: string, pickup: string): string {
  if (daysBetween(due, pickup) >= 1) return due
  const dayBefore = addDays(pickup, -1)
  return daysBetween(today, dayBefore) >= 0 ? dayBefore : today
}

export interface ExistingPayment { kind: PaymentKind; amount: number; status: string }
export interface PlannedPayment { kind: PaymentKind; amount: number; dueDate: string }

/**
 * The next payment request(s) for a booking: on approval the first (or full) payment, later the
 * balance; plus the transfer deposit once it is due within its window (or at once for late
 * bookings). Returns [] when nothing is left to request.
 */
export function nextPayments(input: {
  terms: PaymentTerms
  total: number | null
  today: string           // company-local YYYY-MM-DD
  pickup: string          // YYYY-MM-DD
  existing: ExistingPayment[]
  depositAmount?: number | null  // the van's own deposit, else the company default
  stage: 'approval' | 'balance'
}): PlannedPayment[] {
  const { terms, today, pickup, stage } = input
  const live = input.existing.filter((p) => p.status !== 'cancelled')
  const out: PlannedPayment[] = []
  // Gift vouchers (migration 181) used on the booking lower what is left to request; the first
  // payment is then worked out on that rest.
  const vouchers = round2(live.filter((p) => p.kind === 'voucher').reduce((a, p) => a + p.amount, 0))
  const total = input.total != null && input.total > 0 ? round2(Math.max(0, input.total - vouchers)) : null
  const requested = round2(live.filter((p) => p.kind !== 'deposit' && p.kind !== 'voucher').reduce((a, p) => a + p.amount, 0))
  const lead = daysBetween(today, pickup)
  const late = terms.payInFullDays != null && lead <= terms.payInFullDays

  if (total != null && requested < total) {
    const rest = round2(total - requested)
    if (requested === 0 && (terms.firstKind === 'full' || late || stage === 'balance')) {
      out.push({ kind: 'full', amount: total, dueDate: dueBeforePickup(addDays(today, terms.firstDueDays), today, pickup) })
    } else if (requested === 0) {
      const first = terms.firstKind === 'fixed' ? Math.min(terms.firstValue, total) : round2(total * Math.min(terms.firstValue, 100) / 100)
      out.push({ kind: first >= total ? 'full' : 'first', amount: round2(first), dueDate: dueBeforePickup(addDays(today, terms.firstDueDays), today, pickup) })
    } else if (stage === 'balance' || late) {
      const due = late ? addDays(today, terms.firstDueDays) : addDays(pickup, -terms.balanceDueDays)
      out.push({ kind: 'balance', amount: rest, dueDate: dueBeforePickup(daysBetween(today, due) < 0 ? today : due, today, pickup) })
    }
  }

  const deposit = input.depositAmount ?? terms.depositAmount
  const hasDeposit = live.some((p) => p.kind === 'deposit')
  if (terms.depositMethod === 'transfer' && deposit && deposit > 0 && !hasDeposit) {
    const due = addDays(pickup, -terms.depositDueDays)
    const sendNow = late || daysBetween(today, due) <= terms.firstDueDays
    if (sendNow) out.push({ kind: 'deposit', amount: round2(deposit), dueDate: dueBeforePickup(daysBetween(today, due) < 0 ? today : due, today, pickup) })
  }
  return out
}

/** The first payment (or the full payment) is requested but not fully paid yet. */
export const firstUnpaid = (live: { kind: PaymentKind; status: string }[]) =>
  live.some((p) => (p.kind === 'first' || p.kind === 'full') && (p.status === 'requested' || p.status === 'partly_paid'))

/** The day the deposit request goes out (first_due_days before it's due, never before today). */
export const depositRequestDay = (terms: PaymentTerms, pickup: string) => addDays(pickup, -(terms.depositDueDays + terms.firstDueDays))

/**
 * Morning job (Kevin 2026-12-29): the transfer deposit is requested on its own, close to pickup.
 *   'send' → deposit by transfer, automatic balance switched on, something already requested on the
 *            booking, no deposit request yet, and its request day has come (pickup not passed).
 * It waits while the first payment (or the full payment) is unpaid (Kevin 2026-12-29); once that is
 * paid it goes the next morning (the request day has passed by then).
 */
export function autoDepositDecision(input: {
  terms: PaymentTerms; today: string; pickup: string; existing: ExistingPayment[]; deposit: number | null
}): 'send' | 'skip' {
  const { terms, today, pickup } = input
  if (!terms.enabled || terms.ownInvoice || !terms.autoBalance || terms.depositMethod !== 'transfer') return 'skip'
  if (!input.deposit || input.deposit <= 0) return 'skip'
  if (daysBetween(today, pickup) < 0) return 'skip'
  const live = input.existing.filter((p) => p.status !== 'cancelled')
  if (live.some((p) => p.kind === 'deposit')) return 'skip'
  if (!live.some((p) => p.kind !== 'deposit' && p.kind !== 'voucher')) return 'skip' // the manager starts every booking
  if (firstUnpaid(live)) return 'skip'
  return today >= depositRequestDay(terms, pickup) ? 'send' : 'skip'
}

/** Amount still open on a request. */
export const openAmount = (p: { amount: number; paid_amount?: number | null }) => round2(Math.max(0, p.amount - Number(p.paid_amount ?? 0)))

/**
 * Nightly job (part 2): what to do for one booking once its balance window has started.
 *   'send'   → request the balance (plus a transfer deposit) automatically
 *   'manager'→ an earlier request is still unpaid: nothing goes out; the manager decides
 *              (they get the balance_due / payment_overdue pushes and act on the booking)
 *   'skip'   → not in the window, nothing requested yet, or the balance already exists
 */
export function autoBalanceDecision(input: {
  terms: PaymentTerms; today: string; pickup: string; existing: ExistingPayment[]
}): 'send' | 'manager' | 'skip' {
  const { terms, today, pickup } = input
  if (!terms.enabled || terms.ownInvoice || !terms.autoBalance) return 'skip'
  const lead = daysBetween(today, pickup)
  if (lead < 0 || lead > terms.balanceDueDays) return 'skip'
  // A redeemed voucher is not a request anyone started (audit 2026-12-27): it doesn't count here.
  const live = input.existing.filter((p) => p.status !== 'cancelled' && p.kind !== 'deposit' && p.kind !== 'voucher')
  if (!live.length) return 'skip' // never requested: the manager starts it from the booking
  if (live.some((p) => p.kind === 'balance' || p.kind === 'full')) return 'skip'
  if (live.some((p) => p.status === 'requested' || p.status === 'partly_paid')) return 'manager'
  return 'send'
}

/**
 * What the morning job (/api/cron/payments) requests for one booking today: the balance (when
 * autoBalanceDecision says 'send'), and the transfer deposit on its own request day (if that is the
 * same morning as the balance, both go in one e-mail). Shared by the cron and the e2e day-by-day
 * replay (morning-jobs.spec), so the test runs the job's real rules. Pure; nothing is sent here.
 */
export function planMorningPayments(input: {
  terms: PaymentTerms; total: number | null; today: string; pickup: string; existing: ExistingPayment[]
  depositAmount: number | null; freeStay?: boolean
}): { decision: ReturnType<typeof autoBalanceDecision>; balance: PlannedPayment[]; deposit: PlannedPayment[] } {
  const { terms, total, today, pickup, existing, depositAmount } = input
  if (input.freeStay) return { decision: 'skip', balance: [], deposit: [] }
  const decision = autoBalanceDecision({ terms, today, pickup, existing })
  const balance = decision === 'send'
    ? nextPayments({ terms, total, today, pickup, existing, depositAmount, stage: 'balance' })
    : []
  const deposit = !balance.some((p) => p.kind === 'deposit')
    && autoDepositDecision({ terms, today, pickup, existing, deposit: depositAmount }) === 'send'
    ? nextPayments({ terms, total: null, today, pickup, existing, depositAmount, stage: 'balance' }).filter((p) => p.kind === 'deposit')
    : []
  return { decision, balance, deposit }
}
