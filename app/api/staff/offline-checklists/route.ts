import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { staffBookings } from '@/lib/supabase/staffBookings'
import { HANDOVER_STAGE_TYPES } from '@/lib/checklists/handoverStage'

// The handover and return checklists due around now (yesterday evening to two days ahead),
// so the tablet can save them for offline use (public/sw.js, OfflinePagesSync).
// Own company only: RLS plus an explicit company_id filter.

type Row = {
  id: string
  checklist_type: string
  booking_id: string
  vehicles: { name: string | null } | null
}
type BookingRow = { id: string; customer_name: string | null; pickup_at: string | null; return_at: string | null }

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
  // 248: the bookings come from staff_bookings (the bookings table is managers only).
  const [pickupsRes, returnsDueRes] = await Promise.all([
    staffBookings(supabase).select('id, customer_name, pickup_at, return_at')
      .eq('company_id', companyId).neq('status', 'cancelled')
      .gte('pickup_at', from).lte('pickup_at', to).limit(50),
    staffBookings(supabase).select('id, customer_name, pickup_at, return_at')
      .eq('company_id', companyId).neq('status', 'cancelled')
      .gte('return_at', from).lte('return_at', to).limit(50),
  ])
  if (pickupsRes.error || returnsDueRes.error) {
    return NextResponse.json({ error: (pickupsRes.error ?? returnsDueRes.error)!.message }, { status: 500 })
  }
  const bookingOf = new Map<string, BookingRow>()
  for (const b of [...(pickupsRes.data ?? []), ...(returnsDueRes.data ?? [])] as BookingRow[]) bookingOf.set(b.id, b)
  const pickupIds = ((pickupsRes.data ?? []) as BookingRow[]).map((b) => b.id)
  const returnIds = ((returnsDueRes.data ?? []) as BookingRow[]).map((b) => b.id)

  const select = 'id, checklist_type, booking_id, vehicles(name)'
  const none = { data: [] as Row[], error: null }
  const [handovers, returns] = await Promise.all([
    pickupIds.length
      ? supabase.from('checklist_instances').select(select)
          .eq('company_id', companyId)
          .in('checklist_type', [...HANDOVER_STAGE_TYPES])
          .neq('status', 'completed')
          .in('booking_id', pickupIds)
          .limit(15)
      : none,
    returnIds.length
      ? supabase.from('checklist_instances').select(select)
          .eq('company_id', companyId)
          .eq('checklist_type', 'return')
          .neq('status', 'completed')
          .in('booking_id', returnIds)
          .limit(15)
      : none,
  ])
  if (handovers.error || returns.error) {
    return NextResponse.json({ error: (handovers.error ?? returns.error)!.message }, { status: 500 })
  }

  const toItem = (r: Row, stage: 'handover' | 'return') => ({
    id: r.id,
    stage,
    vehicle: r.vehicles?.name ?? null,
    customer: bookingOf.get(r.booking_id)?.customer_name ?? null,
    at: stage === 'handover' ? bookingOf.get(r.booking_id)?.pickup_at ?? null : bookingOf.get(r.booking_id)?.return_at ?? null,
  })
  const checklists = [
    ...((handovers.data ?? []) as unknown as Row[]).map((r) => toItem(r, 'handover')),
    ...((returns.data ?? []) as unknown as Row[]).map((r) => toItem(r, 'return')),
  ].sort((a, b) => (a.at ?? '').localeCompare(b.at ?? ''))

  return NextResponse.json({ checklists }, { headers: { 'Cache-Control': 'no-store' } })
}
