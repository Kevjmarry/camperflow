// Kevin 2026-12-14: when the company chose "Send the balance request automatically"
// (Company → Payments), CamperFlow does the final-payment step itself, so the booking page shows
// what CamperFlow does instead of a "Remind me" switch, and Operations doesn't remind staff about it.
// The automatic send follows autoBalanceDecision (lib/payments/terms.ts): only once a first payment
// was requested and paid; an unpaid first payment goes to the manager (notification).

import { addDays, type PaymentTerms } from './terms'

export type BalanceAutoState =
  | 'sent'          // the balance request exists (sent automatically or by staff)
  | 'full'          // paid in one payment: no final payment
  | 'waiting'       // first payment paid: CamperFlow sends the balance request on its day
  | 'first_unpaid'  // first payment still open: on the day, the manager gets a notification
  | 'not_started'   // nothing requested yet: staff request the first payment on the booking

type Payment = { kind: string; status: string; created_at?: string | null }

/** null = the company sends it itself (payments off, own invoices, or automatic sending off): keep the reminder. */
export function balanceAutoState(
  terms: Pick<PaymentTerms, 'enabled' | 'ownInvoice' | 'autoBalance'>,
  payments: Payment[],
): { state: BalanceAutoState; sentAt: string | null } | null {
  if (!terms.enabled || terms.ownInvoice || !terms.autoBalance) return null
  const live = payments.filter((p) => p.status !== 'cancelled' && p.kind !== 'deposit')
  const balance = live.find((p) => p.kind === 'balance')
  if (balance) return { state: 'sent', sentAt: balance.created_at ?? null }
  if (live.some((p) => p.kind === 'full')) return { state: 'full', sentAt: null }
  if (!live.length) return { state: 'not_started', sentAt: null }
  if (live.some((p) => p.status === 'requested' || p.status === 'partly_paid')) return { state: 'first_unpaid', sentAt: null }
  return { state: 'waiting', sentAt: null }
}

/** The day the nightly job sends the balance request: pickup minus the balance days (never before today). */
export function balanceSendDay(pickupDay: string, balanceDueDays: number, today: string): string {
  const day = addDays(pickupDay, -balanceDueDays)
  return day < today ? today : day
}

/** CamperFlow handles it (or nothing is left to do): no reminder for staff. */
export const balanceHandledByCamperFlow = (s: { state: BalanceAutoState } | null) =>
  !!s && (s.state === 'sent' || s.state === 'full' || s.state === 'waiting')
