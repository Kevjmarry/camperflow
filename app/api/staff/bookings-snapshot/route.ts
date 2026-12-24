import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadTimelineRequests } from '@/lib/staff/timelineRequests'
import { getCompanyClock } from '@/lib/checklists/missedHandover'

async function resolveProfile(supabase: Awaited<ReturnType<typeof createClient>>, userId: string) {
  const { data: profile, error: profileError } = await supabase
    .from('staff_profiles')
    .select('can_manage, role, company_id')
    .eq('auth_user_id', userId)
    .single()
  return {
    canManage: profileError ? true : (profile?.can_manage ?? false),
    isAdmin: profileError ? false : profile?.role === 'admin',
    companyId: profile?.company_id ?? null,
  }
}

// Speed (Kevin 2026-12-24): by default only bookings from the last 12 months and later are sent
// (?all=1 sends every one); the slow parts run at the same time; every read is scoped to the company.
const RECENT_MONTHS = 12

export async function GET(req: Request) {
  const all = new URL(req.url).searchParams.get('all') === '1'
  const supabase = await createClient()
  const { data: { user }, error: authError } = await supabase.auth.getUser()
  if (authError || !user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const { canManage, isAdmin, companyId } = await resolveProfile(supabase, user.id)

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let rawBookings: any[] = []

  const since = new Date(Date.now() - RECENT_MONTHS * 31 * 86_400_000).toISOString()
  if (canManage) {
    if (!companyId) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    let q = supabase
      .from('bookings')
      .select('*, vehicles(id, name, status)')
      .eq('company_id', companyId)
    if (!all) q = q.or(`pickup_at.gte.${since},return_at.gte.${since}`)
    const { data, error } = await q.order('pickup_at', { ascending: true })

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    rawBookings = data ?? []
  } else {
    const { data, error } = await supabase.rpc('list_staff_bookings_redacted')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    const filtered = (data ?? []) as any[]
    const vehicleIds = [...new Set(filtered.map((b) => b.vehicle_id).filter(Boolean))] as string[]

    if (vehicleIds.length > 0) {
      let vq = supabase
        .from('vehicles')
        .select('id, name, status')
        .in('id', vehicleIds)
      if (companyId) vq = vq.eq('company_id', companyId)
      const { data: vehicles } = await vq

      const vehicleMap = new Map(vehicles?.map((v) => [v.id, { name: v.name, status: v.status }]) ?? [])
      rawBookings = filtered.map((b) => ({
        ...b,
        vehicle_name: b.vehicle_id ? (vehicleMap.get(b.vehicle_id)?.name ?? null) : null,
        vehicle_status: b.vehicle_id ? (vehicleMap.get(b.vehicle_id)?.status ?? null) : null,
      }))
    } else {
      rawBookings = filtered
    }
  }

  const bookingIds = rawBookings.map((b) => b.id as string)
  const checklistsByBooking: Record<string, any[]> = {}

  const loadInstances = async () => {
    if (bookingIds.length === 0) return
    // In slices, so a long list doesn't make one huge request.
    const slices: string[][] = []
    for (let i = 0; i < bookingIds.length; i += 300) slices.push(bookingIds.slice(i, i + 300))
    const results = await Promise.all(slices.map((ids) => {
      let q = supabase
        .from('checklist_instances')
        .select('id, booking_id, status, checklist_instance_items(checked)')
        .in('booking_id', ids)
      if (companyId) q = q.eq('company_id', companyId)
      return q
    }))
    for (const { data: instances } of results) {
      for (const inst of instances ?? []) {
        const bid = inst.booking_id as string
        if (!checklistsByBooking[bid]) checklistsByBooking[bid] = []
        checklistsByBooking[bid].push(inst)
      }
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const loadBlocks = async (): Promise<any[]> => {
    if (!companyId) return []
    const now = new Date().toISOString()
    const { data: blocks, error: blocksError } = await supabase
      .from('vehicle_blocks')
      .select('id, vehicle_id, label, block_type, start_at, end_at, source_type, source_reference, sync_locked, vehicles(name)')
      .eq('company_id', companyId)
      .gte('end_at', now)
      .order('start_at', { ascending: true })

    // If sync_locked column is missing (migration 065 not yet applied), retry
    // without it so blocks still appear in the UI.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let rawBlocks: any[] | null = blocks
    if (blocksError) {
      const { data: fallback } = await supabase
        .from('vehicle_blocks')
        .select('id, vehicle_id, label, block_type, start_at, end_at, source_type, source_reference, vehicles(name)')
        .eq('company_id', companyId)
        .gte('end_at', now)
        .order('start_at', { ascending: true })
      rawBlocks = fallback
    }

    return (rawBlocks ?? []).map((bl) => ({
      id: bl.id,
      vehicleId: bl.vehicle_id,
      vehicleName: (bl.vehicles as any)?.name ?? null,
      label: bl.label ?? null,
      blockType: bl.block_type ?? null,
      startAt: bl.start_at,
      endAt: bl.end_at,
      sourceType: bl.source_type ?? null,
      sourceReference: bl.source_reference ?? null,
      syncLocked: (bl as any).sync_locked ?? false,
    }))
  }

  // The company's "now" (demo-aware: the demo company's frozen date) so the timeline is centred on
  // the same day as Operations, and pending widget requests holding dates (faded bars). Scoped by company_id.
  const [, vehicleBlocks, clock, requests] = await Promise.all([
    loadInstances(),
    loadBlocks(),
    companyId ? getCompanyClock(supabase, companyId) : Promise.resolve(null),
    companyId ? loadTimelineRequests(supabase, companyId) : Promise.resolve([]),
  ])

  const bookings = rawBookings.map((b) => ({
    ...b,
    checklists: checklistsByBooking[b.id] ?? [],
  }))

  return NextResponse.json(
    { canManage, isAdmin, bookings, vehicleBlocks, requests, olderHidden: canManage && !all, companyNow: clock?.now ?? null, companyTimezone: clock?.timeZone ?? null },
    { headers: { 'Cache-Control': 'no-store' } },
  )
}
