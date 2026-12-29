import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { emailInvoice, loadPaymentContext, toPayment } from '@/lib/payments/server'

// Guest payments part 1 (migration 161): the company uploads the tax invoice it issued in its
// own accounting software (PDF). It is stored in booking-documents/{company}/{booking}/ (107
// storage rules: own company only), the payment is marked "invoice sent", and the PDF is e-mailed
// to the guest. Managers only (update_payment checks).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX = 10 * 1024 * 1024

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const { data: current } = await supabase.from('booking_payments').select('*').eq('id', id).maybeSingle()
  if (!current) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const p = toPayment(current as Record<string, unknown>)

  const form = await request.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'no_file' }, { status: 400 })
  if (file.size > MAX) return NextResponse.json({ error: 'too_big' }, { status: 413 })
  const bytes = Buffer.from(await file.arrayBuffer())
  if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return NextResponse.json({ error: 'not_pdf' }, { status: 400 })

  const path = `${p.company_id}/${p.booking_id}/tax-invoice-${p.number}-${Date.now()}.pdf`
  const up = await supabase.storage.from('booking-documents').upload(path, bytes, { contentType: 'application/pdf', upsert: false })
  if (up.error) return NextResponse.json({ error: 'upload_failed' }, { status: 500 })

  const { data, error } = await supabase.rpc('update_payment', { p_payment_id: id, p_action: 'invoice_sent', p_path: path })
  if (error) return NextResponse.json({ error: error.message.includes('no_permission') ? 'no_permission' : 'failed' }, { status: error.message.includes('no_permission') ? 403 : 500 })

  const ctx = await loadPaymentContext(supabase, p.booking_id)
  // Kevin 2026-12-29: e-mailing the guest is a choice (the tick in the booking page); off = only kept.
  const send = form?.get('send') !== '0'
  const emailed = ctx && send ? await emailInvoice(ctx, p, bytes, `tax-invoice-${ctx.booking.booking_number}.pdf`, supabase) : false
  // 234: record that the PDF really went out (the booking page says 'e-mailed' only then). Before 234 is
  // applied the action is refused; the upload itself has already worked.
  if (emailed) await supabase.rpc('update_payment', { p_payment_id: id, p_action: 'invoice_emailed' })
  return NextResponse.json({ ok: true, payment: toPayment(data as Record<string, unknown>), emailed })
}
