import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadPaymentContext, toPayment } from '@/lib/payments/server'
import { round2 } from '@/lib/payments/terms'

// Gift vouchers V1 (migration 181): use a voucher on a booking (managers).
//   { bookingId, code, amount } → a paid voucher payment on the booking.
// At most the part of the booking total not yet requested (cancel an unpaid request first to use
// more). redeem_voucher() checks the company, the role, the voucher (active, currency, balance,
// expiry) and refuses free stays.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
// voucher_not_found before not_found: the first key the error message contains wins.
const STATUS: Record<string, number> = {
  voucher_not_found: 404, voucher_not_active: 409, voucher_expired: 409, voucher_balance: 409, currency_mismatch: 409,
  no_permission: 403, not_found: 404, booking_cancelled: 409, bad_amount: 400, free_stay: 409,
}
const codeOf = (msg: string) => Object.keys(STATUS).find((k) => msg.includes(k)) ?? 'failed'

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { bookingId?: unknown; code?: unknown; amount?: unknown }
  const bookingId = typeof body.bookingId === 'string' && UUID_RE.test(body.bookingId) ? body.bookingId : null
  if (!bookingId) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase().slice(0, 20) : ''
  if (!code) return NextResponse.json({ error: 'voucher_not_found' }, { status: 404 })
  const amount = round2(Number(body.amount))
  if (!(amount > 0)) return NextResponse.json({ error: 'bad_amount' }, { status: 400 })

  const ctx = await loadPaymentContext(supabase, bookingId)
  if (!ctx) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (ctx.total != null) {
    const taken = ctx.payments.filter((p) => p.status !== 'cancelled' && p.kind !== 'deposit').reduce((a, p) => a + p.amount, 0)
    const room = round2(Math.max(0, ctx.total - taken))
    if (amount > room) return NextResponse.json({ error: 'over_open', room }, { status: 409 })
  }

  const { data, error } = await supabase.rpc('redeem_voucher', { p_booking_id: bookingId, p_code: code, p_amount: amount })
  if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
  return NextResponse.json({ ok: true, created: [toPayment(data as Record<string, unknown>)] })
}
