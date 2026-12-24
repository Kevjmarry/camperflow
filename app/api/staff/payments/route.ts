import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createRequest, emailPaymentRequest, loadPaymentContext, requestNext } from '@/lib/payments/server'

// Guest payments part 1 (migration 161): create payment requests for a booking.
//   { bookingId, stage: 'approval' | 'balance' }  → the next request(s) by the company's terms
//   { bookingId, custom: { amount, dueDate, method, kind? } } → one request with any amount
// Runs as the signed-in staff member; create_payment_request checks the company and role.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const STATUS: Record<string, number> = { no_permission: 403, not_found: 404, booking_cancelled: 409, bad_amount: 400, bad_kind: 400, no_price: 409, no_pickup: 409, free_stay: 409 }
const codeOf = (msg: string) => Object.keys(STATUS).find((k) => msg.includes(k)) ?? 'failed'

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as {
    bookingId?: unknown; stage?: unknown
    custom?: { amount?: unknown; dueDate?: unknown; method?: unknown; kind?: unknown; note?: unknown }
  }
  const bookingId = typeof body.bookingId === 'string' && UUID_RE.test(body.bookingId) ? body.bookingId : null
  if (!bookingId) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const origin = request.nextUrl.origin

  if (body.custom) {
    const amount = Number(body.custom.amount)
    const due = typeof body.custom.dueDate === 'string' && DATE_RE.test(body.custom.dueDate) ? body.custom.dueDate : null
    const method = body.custom.method === 'cash' ? 'cash' : body.custom.method === 'transfer' ? 'transfer' : null
    const kind = ['first', 'balance', 'full', 'deposit', 'custom'].includes(String(body.custom.kind)) ? String(body.custom.kind) as 'custom' : 'custom'
    if (!(amount > 0)) return NextResponse.json({ error: 'bad_amount' }, { status: 400 })
    const res = await createRequest(supabase, bookingId, kind, amount, due, method, typeof body.custom.note === 'string' ? body.custom.note.slice(0, 500) : null)
    if (!res.ok) { const c = codeOf(res.error); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
    const ctx = await loadPaymentContext(supabase, bookingId)
    const emailed = ctx ? await emailPaymentRequest(supabase, ctx, res.payment, origin) : false
    return NextResponse.json({ ok: true, created: [res.payment], emailed })
  }

  const stage = body.stage === 'balance' ? 'balance' : 'approval'
  const res = await requestNext(supabase, bookingId, stage, origin)
  if (!res.ok) { const c = codeOf(res.error); return NextResponse.json({ error: c, created: res.created }, { status: STATUS[c] ?? 500 }) }
  return NextResponse.json({ ok: true, created: res.created, emailed: 'emailed' in res ? res.emailed : undefined, skipped: 'skipped' in res ? res.skipped : undefined })
}
