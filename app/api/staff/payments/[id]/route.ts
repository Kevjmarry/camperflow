import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailPaymentRequest, emailReceived, loadPaymentContext, toPayment } from '@/lib/payments/server'

// Guest payments part 1 (migration 161): change one payment request.
//   received { amount, method? } (any staff) → guest "thank you", company "issue the tax invoice"
//   edit { amount?, dueDate?, method? } / cancel / invoice_sent / refund_due / refunded (managers)
//   resend → the payment request e-mail again (managers)
//   release_voucher → undo a voucher payment (managers, migration 181)
// update_payment() checks the company and role.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ACTIONS = ['received', 'edit', 'cancel', 'invoice_sent', 'refund_due', 'refunded', 'resend', 'release_voucher']
const STATUS: Record<string, number> = { invoice_already_sent: 409, no_permission: 403, not_found: 404, already_paid: 409, over_remaining: 409, cancelled: 409, not_a_paid_deposit: 409, bad_amount: 400, bad_method: 400 }
const codeOf = (msg: string) => Object.keys(STATUS).find((k) => msg.includes(k)) ?? 'failed'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { action?: unknown; amount?: unknown; dueDate?: unknown; method?: unknown }
  const action = String(body.action ?? '')
  if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'bad_action' }, { status: 400 })
  const origin = request.nextUrl.origin

  const { data: current } = await supabase.from('booking_payments').select('*').eq('id', id).maybeSingle()
  if (!current) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  // Gift vouchers (migration 181): undo a voucher payment; the money goes back on the voucher.
  if (action === 'release_voucher') {
    const { data, error } = await supabase.rpc('release_voucher_payment', { p_payment_id: id })
    if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
    return NextResponse.json({ ok: true, payment: toPayment(data as Record<string, unknown>) })
  }

  if (action === 'resend') {
    const ctx = await loadPaymentContext(supabase, current.booking_id as string)
    const p = toPayment(current as Record<string, unknown>)
    if (!ctx || p.status === 'cancelled' || p.status === 'paid') return NextResponse.json({ error: 'not_open' }, { status: 409 })
    const { data: staff } = await supabase.rpc('current_staff_company_id')
    if (staff !== ctx.companyId) return NextResponse.json({ error: 'no_permission' }, { status: 403 })
    const emailed = await emailPaymentRequest(supabase, ctx, p, origin, { reminder: true })
    return NextResponse.json({ ok: true, emailed })
  }

  const amount = body.amount === undefined || body.amount === null || body.amount === '' ? null : Number(body.amount)
  if (amount !== null && !(amount > 0)) return NextResponse.json({ error: 'bad_amount' }, { status: 400 })
  const due = typeof body.dueDate === 'string' && DATE_RE.test(body.dueDate) ? body.dueDate : null
  const method = body.method === 'cash' || body.method === 'transfer' ? body.method : null

  const { data, error } = await supabase.rpc('update_payment', {
    p_payment_id: id, p_action: action, p_amount: amount, p_due_date: due, p_method: method, p_path: null,
  })
  if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
  const payment = toPayment(data as Record<string, unknown>)

  let emailed: { guest: boolean; company: boolean } | null = null
  if (action === 'received' && amount) {
    const ctx = await loadPaymentContext(supabase, payment.booking_id)
    if (ctx) emailed = await emailReceived(ctx, payment, amount, origin, supabase)
  }
  return NextResponse.json({ ok: true, payment, emailed })
}
