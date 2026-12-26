import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { CLOSED_LABEL, sharedSpans } from '@/lib/booking/closedDays'

export async function POST(request: NextRequest) {
  try {
    const supabase = await createServerClient()

    const { data: { user }, error: authError } = await supabase.auth.getUser()
    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { data: callerProfile, error: callerError } = await supabase
      .from('staff_profiles')
      .select('company_id, role, can_manage')
      .eq('auth_user_id', user.id)
      .single()

    if (callerError || !callerProfile) {
      return NextResponse.json({ error: 'Profile not found' }, { status: 403 })
    }

    if (callerProfile.role !== 'admin' && !callerProfile.can_manage) {
      return NextResponse.json({ error: 'Insufficient permissions' }, { status: 403 })
    }

    const { data: company, error: companyError } = await supabase
      .from('companies')
      .select('over_limit, included_vehicles, purchased_extra_vehicles')
      .eq('id', callerProfile.company_id)
      .single()

    if (companyError || !company) {
      return NextResponse.json({ error: 'Company not found' }, { status: 403 })
    }

    if (company.over_limit) {
      return NextResponse.json({ error: 'over_limit' }, { status: 402 })
    }

    const vehicleLimit = (company.included_vehicles ?? 0) + (company.purchased_extra_vehicles ?? 0)
    if (vehicleLimit > 0) {
      const { count: vehicleCount } = await supabase
        .from('vehicles')
        .select('id', { count: 'exact', head: true })
        .eq('company_id', callerProfile.company_id)
        .eq('lifecycle_status', 'active')

      if ((vehicleCount ?? 0) >= vehicleLimit) {
        return NextResponse.json({ error: 'vehicle_limit_reached' }, { status: 402 })
      }
    }

    const body = await request.json()
    const {
      name, registration_plate, vehicle_category, make, model, year,
      vin, length_m, width_m, height_m, notes,
      operational_hold, hold_reason, seats,
    } = body
    // Seats (1–20, as the database allows); anything else is left empty.
    const seatsNum = Number.isInteger(seats) && seats >= 1 && seats <= 20 ? seats : null

    const { data: vehicle, error: insertError } = await supabase
      .from('vehicles')
      .insert({
        company_id: callerProfile.company_id,
        name,
        registration_plate: typeof registration_plate === 'string' && registration_plate.trim() ? registration_plate.trim() : null,
        vehicle_category: vehicle_category ?? 'motorhome',
        make,
        model,
        year,
        seats: seatsNum,
        vin: vin ?? null,
        length_m: length_m ?? null,
        width_m: width_m ?? null,
        height_m: height_m ?? null,
        notes: notes ?? null,
        operational_hold: operational_hold ?? false,
        hold_reason: hold_reason ?? null,
      })
      .select()
      .single()

    if (insertError) {
      // Migration 225 checks the limit again in the database (two vans added at once).
      if (insertError.hint === 'vehicle_limit') return NextResponse.json({ error: 'vehicle_limit_reached' }, { status: 402 })
      return NextResponse.json({ error: insertError.message }, { status: 500 })
    }

    // Kevin 2026-12-25: a new van gets the company's closed season, i.e. the future "Closed" days
    // every other active van has (Pricing → Season calendar → Closed). Best effort: the van is
    // created even if this copy fails.
    try {
      const companyId = callerProfile.company_id as string
      const { data: vans } = await supabase.from('vehicles').select('id')
        .eq('company_id', companyId).eq('lifecycle_status', 'active').neq('id', vehicle.id)
      const ids = (vans ?? []).map((v) => v.id as string)
      if (ids.length) {
        const nowIso = new Date().toISOString()
        const { data: closed } = await supabase.from('vehicle_blocks').select('vehicle_id, start_at, end_at')
          .eq('company_id', companyId).in('vehicle_id', ids).eq('source_type', 'manual').eq('label', CLOSED_LABEL).gt('end_at', nowIso)
        const spans = sharedSpans(ids.map((id) => (closed ?? []).filter((b) => b.vehicle_id === id)
          .map((b) => [Date.parse(b.start_at as string), Date.parse(b.end_at as string)] as [number, number])))
        if (spans.length) {
          await supabase.from('vehicle_blocks').insert(spans.map(([a, b]) => ({
            company_id: companyId, vehicle_id: vehicle.id, source_type: 'manual', source_booking_id: `manual_${crypto.randomUUID()}`,
            source_reference: null, label: CLOSED_LABEL, block_type: 'unavailable',
            start_at: new Date(a).toISOString(), end_at: new Date(b).toISOString(),
          })))
        }
      }
    } catch (e) {
      console.error('[vehicles POST] closed season copy failed:', e)
    }

    return NextResponse.json(vehicle, { status: 201 })
  } catch (err) {
    console.error('[vehicles POST] error:', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
