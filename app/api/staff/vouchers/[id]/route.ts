import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailVoucher, emailVoucherInvoiceTask, emailVoucherPayment, loadVoucherCompany, toVoucher, voucherCardLink } from '@/lib/vouchers/server'
import { loadGuestMessageSetting } from '@/lib/guestMessages/settings'

// Gift vouchers V1 (migration 181): change one voucher (managers; update_voucher() checks).
//   paid { method }     → active; e-mail delivery: the PDF goes to the buyer at once;
//                         single-purpose: the company is asked to issue the tax invoice
//   cancel / sent (posted) / invoice_sent / expiry { date }
//   resend              → the PDF again (active) or the payment details again (waiting for payment)

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const ACTIONS = ['paid', 'cancel', 'sent', 'invoice_sent', 'expiry', 'resend']
const STATUS: Record<string, number> = {
  no_permission: 403, not_found: 404, not_pending: 409, not_active: 409, voucher_used: 409, bad_method: 400, bad_date: 400,
}
const codeOf = (msg: string) => Object.keys(STATUS).find((k) => msg.includes(k)) ?? 'failed'

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { action?: unknown; method?: unknown; date?: unknown }
  const action = String(body.action ?? '')
  if (!ACTIONS.includes(action)) return NextResponse.json({ error: 'bad_action' }, { status: 400 })
  const origin = request.nextUrl.origin

  if (action === 'resend') {
    const { data: row } = await supabase.from('vouchers').select('*').eq('id', id).maybeSingle()
    if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    if (row.status === 'cancelled') return NextResponse.json({ error: 'not_active' }, { status: 409 })
    // Managers only: update_voucher('emailed') checks the role before anything is sent.
    const { error } = await supabase.rpc('update_voucher', { p_voucher_id: id, p_action: 'emailed' })
    if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
    const v = toVoucher(row as Record<string, unknown>)
    const co = await loadVoucherCompany(supabase, v.company_id)
    // "Send again" is a button: always sent, with the company's own text (Guest messages, 203).
    const own = await loadGuestMessageSetting(supabase, v.company_id, v.status === 'active' ? 'voucher_sent' : 'voucher_payment', v.locale)
    const emailed = v.status === 'active' ? await emailVoucher(v, co, { subject: own.subject, body: own.body, text: own.text })
      : await emailVoucherPayment(v, co, await voucherCardLink(supabase, v.id, process.env.NEXT_PUBLIC_APP_URL || origin), { subject: own.subject, body: own.body, text: own.text })
    return NextResponse.json({ ok: true, emailed })
  }

  const method = body.method === 'cash' || body.method === 'card' ? body.method : 'transfer'
  const date = typeof body.date === 'string' && DATE_RE.test(body.date) ? body.date : null
  const { data, error } = await supabase.rpc('update_voucher', {
    p_voucher_id: id, p_action: action, p_method: action === 'paid' ? method : null, p_date: action === 'expiry' ? date : null,
  })
  if (error) { const c = codeOf(error.message); return NextResponse.json({ error: c }, { status: STATUS[c] ?? 500 }) }
  let voucher = toVoucher(data as Record<string, unknown>)

  let emailed = false
  if (action === 'paid') {
    const co = await loadVoucherCompany(supabase, voucher.company_id)
    const gm = await loadGuestMessageSetting(supabase, voucher.company_id, 'voucher_sent', voucher.locale)
    if (voucher.delivery === 'email' && gm.autoSend) {
      emailed = await emailVoucher(voucher, co, { subject: gm.subject, body: gm.body, text: gm.text })
      if (emailed) {
        const { data: d } = await supabase.rpc('update_voucher', { p_voucher_id: id, p_action: 'emailed' })
        if (d) voucher = toVoucher(d as Record<string, unknown>)
      }
    }
    await emailVoucherInvoiceTask(voucher, co, origin)
  }
  return NextResponse.json({ ok: true, voucher, emailed })
}
