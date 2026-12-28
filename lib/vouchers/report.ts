// Gift vouchers V3: Reports → Vouchers. Pure totals and CSV for the accountant, from the
// company's vouchers and voucher payments (read by staff under RLS, migration 181).
//  * sold     — vouchers created in the period (not cancelled), at their face value
//  * paid     — vouchers paid in the period
//  * used     — voucher payments on bookings in the period
//  * expired  — money left on vouchers that expired in the period (before today)
//  * waiting  — vouchers waiting for payment now
//  * owed     — money left on valid vouchers now: what the company still owes to guests
// Every total is kept per currency.

import { voucherState, type VoucherState } from './state'

export interface ReportVoucher {
  id: string; number: string; amount: number; currency: string; status: string
  buyerName: string; recipientName: string | null; createdAt: string; paidAt: string | null
  paidMethod: string | null; vatMode: string | null; invoiceStatus: string | null
  expiresAt: string | null; source: string | null
}

export interface ReportUse {
  id: string; voucherId: string; voucherNumber: string; bookingNumber: string; customer: string
  amount: number; currency: string; date: string; invoiceStatus: string | null
}

export type Money = Record<string, number>
export interface Total { count: number; money: Money }
export interface VoucherReport {
  sold: Total; paid: Total; used: Total; expired: Total; waiting: Total; owed: Total
  balances: Record<string, number>; states: Record<string, VoucherState>
}

const r2 = (n: number) => Math.round(n * 100) / 100

/** A timestamp as the company's calendar day (YYYY-MM-DD); an unknown time zone counts as UTC. */
export function localDay(ts: string, timeZone: string): string {
  const d = new Date(ts)
  if (Number.isNaN(d.getTime())) return ts.slice(0, 10)
  try { return d.toLocaleDateString('en-CA', { timeZone }) } catch { return d.toISOString().slice(0, 10) }
}
const empty = (): Total => ({ count: 0, money: {} })
function add(t: Total, currency: string, amount: number) {
  t.count += 1
  t.money[currency] = r2((t.money[currency] ?? 0) + amount)
}
const inPeriod = (d: string | null, from: string, to: string) => !!d && d.slice(0, 10) >= from && d.slice(0, 10) <= to

/** from / to / today as YYYY-MM-DD; to is inclusive. `uses` are all live voucher payments. */
export function buildVoucherReport(vouchers: ReportVoucher[], uses: ReportUse[], from: string, to: string, today: string): VoucherReport {
  const usedBy: Record<string, number> = {}
  for (const u of uses) usedBy[u.voucherId] = r2((usedBy[u.voucherId] ?? 0) + u.amount)

  const rep: VoucherReport = { sold: empty(), paid: empty(), used: empty(), expired: empty(), waiting: empty(), owed: empty(), balances: {}, states: {} }
  for (const v of vouchers) {
    const balance = r2(v.amount - (usedBy[v.id] ?? 0))
    const state = voucherState({ status: v.status, balance, expiresAt: v.expiresAt, today })
    rep.balances[v.id] = balance
    rep.states[v.id] = state
    if (v.status === 'cancelled') continue
    if (inPeriod(v.createdAt, from, to)) add(rep.sold, v.currency, v.amount)
    if (v.status === 'active' && inPeriod(v.paidAt, from, to)) add(rep.paid, v.currency, v.amount)
    if (state === 'pending_payment') add(rep.waiting, v.currency, v.amount)
    if (state === 'active') add(rep.owed, v.currency, balance)
    if (state === 'expired' && inPeriod(v.expiresAt, from, to)) add(rep.expired, v.currency, balance)
  }
  for (const u of uses) if (inPeriod(u.date, from, to)) add(rep.used, u.currency, u.amount)
  return rep
}

function csv(rows: (string | number | null)[][]): string {
  const esc = (v: string | number | null) => {
    const s = v == null ? '' : String(v)
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return rows.map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n'
}

const invoiceText = (s: string | null) => (s === 'sent' ? 'sent' : s === 'to_send' ? 'to issue' : '')

/** Vouchers created in the period, for the accountant (same CSV style as the payments export). */
export function vouchersSoldCsv(vouchers: ReportVoucher[], rep: VoucherReport, from: string, to: string): string {
  const head = ['Voucher', 'Created', 'Buyer', 'Recipient', 'Amount', 'Currency', 'Status', 'Paid on', 'Method', 'VAT', 'Tax invoice', 'Valid until', 'Left', 'Source']
  const rows = vouchers.filter((v) => inPeriod(v.createdAt, from, to)).map((v) => [
    v.number, v.createdAt.slice(0, 10), v.buyerName, v.recipientName ?? '', v.amount.toFixed(2), v.currency,
    rep.states[v.id] ?? v.status, v.paidAt ? v.paidAt.slice(0, 10) : '', v.paidMethod ?? '',
    v.vatMode === 'single' ? 'single-purpose' : v.vatMode === 'multi' ? 'multi-purpose' : '',
    invoiceText(v.invoiceStatus), v.expiresAt ?? '', v.status === 'cancelled' ? '' : Math.max(0, rep.balances[v.id] ?? 0).toFixed(2), v.source ?? '',
  ])
  return csv([head, ...rows])
}

/** Vouchers used on bookings in the period. */
export function vouchersUsedCsv(uses: ReportUse[], vouchers: ReportVoucher[], from: string, to: string): string {
  const vat: Record<string, string | null> = {}
  for (const v of vouchers) vat[v.id] = v.vatMode
  const head = ['Date', 'Booking', 'Customer', 'Voucher', 'Amount', 'Currency', 'VAT', 'Tax invoice']
  const rows = uses.filter((u) => inPeriod(u.date, from, to)).map((u) => [
    u.date.slice(0, 10), u.bookingNumber, u.customer, u.voucherNumber, u.amount.toFixed(2), u.currency,
    vat[u.voucherId] === 'single' ? 'single-purpose' : vat[u.voucherId] === 'multi' ? 'multi-purpose' : '',
    invoiceText(u.invoiceStatus),
  ])
  return csv([head, ...rows])
}
