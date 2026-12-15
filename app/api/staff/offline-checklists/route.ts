import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { HANDOVER_STAGE_TYPES } from '@/lib/checklists/handoverStage'

// The handover and return checklists due around now (yesterday evening to two days ahead),
// so the tablet can save them for offline use (public/sw.js, OfflinePagesSync).
// Own company only: RLS plus an explicit company_id filter.

type Row = {
  id: string
  checklist_type: string
  vehicles: { name: string | null } | null
  booking: { customer_name: string | null; pickup_at: string | null; return_at: string | null } | null
}

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .limit(1)
    .maybeSingle()
  const companyId = profile?.company_id as string | undefined
  if (!companyId) return NextResponse.json({ error: 'No company' }, { status: 403 })

  const from = new Date(Date.now() - 12 * 3600_000).toISOString()
  const to = new Date(Date.now() + 48 * 3600_000).toISOString()
  const select = 'id, checklist_type, vehicles(name), booking:bookings!inner(customer_name, pickup_at, return_at, status)'

  const [handovers, returns] = await Promise.all([
    supabase.from('checklist_instances').select(select)
      .eq('company_id', companyId)
      .in('checklist_type', [...HANDOVER_STAGE_TYPES])
      .neq('status', 'completed')
      .neq('booking.status', 'cancelled')
      .gte('booking.pickup_at', from).lte('booking.pickup_at', to)
      .limit(15),
    supabase.from('checklist_instances').select(select)
      .eq('company_id', companyId)
      .eq('checklist_type', 'return')
      .neq('status', 'completed')
      .neq('booking.status', 'cancelled')
      .gte('booking.return_at', from).lte('booking.return_at', to)
      .limit(15),
  ])
  if (handovers.error || returns.error) {
    return NextResponse.json({ error: (handovers.error ?? returns.error)!.message }, { status: 500 })
  }

  const toItem = (r: Row, stage: 'handover' | 'return') => ({
    id: r.id,
    stage,
    vehicle: r.vehicles?.name ?? null,
    customer: r.booking?.customer_name ?? null,
    at: stage === 'handover' ? r.booking?.pickup_at ?? null : r.booking?.return_at ?? null,
  })
  const checklists = [
    ...((handovers.data ?? []) as unknown as Row[]).map((r) => toItem(r, 'handover')),
    ...((returns.data ?? []) as unknown as Row[]).map((r) => toItem(r, 'return')),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))

  return NextResponse.json({ checklists }, { headers: { 'Cache-Control': 'no-store' } })
}
