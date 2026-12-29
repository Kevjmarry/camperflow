import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadPaymentContext, paymentEmailPreview, type PaymentEmailType } from '@/lib/payments/server'

// Kevin 2026-12-29: the View links on a payment show the request (or ?type=reminder / invoice) exactly as
// the guest gets it, built by the sending code for this booking. Nothing is sent or stored. Staff
// of the payment's own company only (RLS reads, plus the company check below).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
  const companyId = profile?.company_id as string | undefined
  if (!companyId) return NextResponse.json({ error: 'no_permission' }, { status: 403 })

  const { data: row } = await supabase.from('booking_payments').select('booking_id').eq('id', id).eq('company_id', companyId).maybeSingle()
  if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const ctx = await loadPaymentContext(supabase, row.booking_id as string)
  const p = ctx?.payments.find((x) => x.id === id)
  if (!ctx || ctx.companyId !== companyId || !p) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const q = new URL(request.url).searchParams.get('type')
  const type: PaymentEmailType = q === 'reminder' || q === 'invoice' || q === 'received' ? q : 'request'
  const origin = (process.env.NEXT_PUBLIC_APP_URL || new URL(request.url).origin).replace(/\/+$/, '')
  const mail = await paymentEmailPreview(supabase, ctx, p, origin, type)
  return NextResponse.json(mail, { headers: { 'Cache-Control': 'no-store' } })
}
