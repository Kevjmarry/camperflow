import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadPaymentContext, paymentEmailPlan } from '@/lib/payments/server'

// Kevin 2026-12-29: what the booking page says about payment e-mails: where they go, whether the
// request e-mail is on, and the balance request CamperFlow sends by itself (and when). Read only;
// staff of the booking's own company (RLS reads, plus the company check below).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(request: NextRequest) {
  const bookingId = new URL(request.url).searchParams.get('booking') ?? ''
  if (!UUID_RE.test(bookingId)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
  const companyId = profile?.company_id as string | undefined
  if (!companyId) return NextResponse.json({ error: 'no_permission' }, { status: 403 })

  const ctx = await loadPaymentContext(supabase, bookingId)
  if (!ctx || ctx.companyId !== companyId) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  return NextResponse.json(await paymentEmailPlan(supabase, ctx), { headers: { 'Cache-Control': 'no-store' } })
}
