import type { SupabaseClient } from '@supabase/supabase-js'
import { loadPaymentContext } from '@/lib/payments/server'
import { round2 } from '@/lib/payments/terms'

// Gift vouchers V2 (migration 182): a request sent from the widget with a voucher code. When a
// manager approves it, the voucher is used on the new booking for the lowest of: what is left on
// the voucher, the most the request allows (the rental price after discounts, voucher_max) and
// the part of the booking total not yet requested. redeem_voucher (181) checks everything again
// (role, company, active, expiry, currency, balance, free stay). Runs as the staff member.

export type RequestVoucherResult =
  | { status: 'none' }
  | { status: 'used'; amount: number; number: string }
  | { status: 'failed'; error: string; number?: string }

export function voucherAmount(balance: number, max: number | null, room: number | null): number {
  const caps = [balance, max, room].filter((n): n is number => n != null && Number.isFinite(n))
  return round2(Math.max(0, Math.min(...caps)))
}

export async function redeemRequestVoucher(supabase: SupabaseClient, requestId: string, bookingId: string): Promise<RequestVoucherResult> {
  const { data: req } = await supabase.from('booking_requests').select('company_id, voucher_id, voucher_max').eq('id', requestId).maybeSingle()
  if (!req?.voucher_id) return { status: 'none' }
  const companyId = req.company_id as string
  const [{ data: v }, { data: used }] = await Promise.all([
    supabase.from('vouchers').select('id, number, code, amount').eq('id', req.voucher_id as string).eq('company_id', companyId).maybeSingle(),
    supabase.from('booking_payments').select('amount').eq('company_id', companyId).eq('voucher_id', req.voucher_id as string).neq('status', 'cancelled'),
  ])
  if (!v) return { status: 'failed', error: 'voucher_not_found' }
  const balance = round2(Number(v.amount) - (used ?? []).reduce((a, p) => a + Number(p.amount), 0))
  const ctx = await loadPaymentContext(supabase, bookingId)
  const room = ctx?.total != null
    ? round2(ctx.total - ctx.payments.filter((p) => p.status !== 'cancelled' && p.kind !== 'deposit').reduce((a, p) => a + p.amount, 0))
    : null
  const amount = voucherAmount(balance, req.voucher_max == null ? null : Number(req.voucher_max), room)
  if (!(amount > 0)) return { status: 'failed', error: balance > 0 ? 'nothing_to_cover' : 'voucher_balance', number: v.number as string }
  const { error } = await supabase.rpc('redeem_voucher', { p_booking_id: bookingId, p_code: v.code, p_amount: amount })
  if (error) {
    const known = ['voucher_not_active', 'voucher_expired', 'voucher_balance', 'currency_mismatch', 'free_stay', 'no_permission']
    return { status: 'failed', error: known.find((k) => error.message.includes(k)) ?? 'failed', number: v.number as string }
  }
  return { status: 'used', amount, number: v.number as string }
}
