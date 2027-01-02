import { createClient } from '@/lib/supabase/server'
import { staffOpsBookings } from '@/lib/supabase/staffBookings'
import { HANDOVER_STAGE_TYPES } from '@/lib/checklists/handoverStage'
import { getCompanyClock, isPickupDayOver } from '@/lib/checklists/missedHandover'

export type OpsMissedHandover = {
  id: string
  bookingNumber: string
  customerName: string
  vehicleName: string
  pickupAt: string
  returnAt: string | null
  /** Handover-stage checklist to complete late; null if none was provisioned. */
  checklistInstanceId: string | null
}

const isUUID = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

/**
 * Confirmed or on-rent bookings whose pickup day has ended (company time zone) without
 * a completed handover. Until it is caught up, the return checklist cannot be completed.
 * (On-rent without a completed handover happens with data set before migration 082.)
 */
export async function getOpsMissedHandovers(): Promise<OpsMissedHandover[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.id) return []
  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id
  if (!isUUID(companyId)) return []

  const clock = await getCompanyClock(supabase, companyId)

  const { data, error } = await staffOpsBookings(supabase)
    .select('id, booking_number, customer_name, vehicle_name, pickup_at, return_at')
    .eq('company_id', companyId)
    .in('booking_status', ['confirmed', 'on_rent'])
    .eq('handover_checklist_done', false)
    .lt('pickup_at', clock.now)
    .order('pickup_at', { ascending: true })
  if (error) throw error

  const missed = (data ?? []).filter((b) => b.pickup_at && isPickupDayOver(b.pickup_at, clock.now, clock.timeZone))
  if (missed.length === 0) return []

  const { data: instances, error: ciError } = await supabase
    .from('checklist_instances')
    .select('id, booking_id, created_at')
    .eq('company_id', companyId)
    .in('checklist_type', [...HANDOVER_STAGE_TYPES])
    .in('booking_id', missed.map((b) => b.id))
    .order('created_at', { ascending: false })
  if (ciError) throw ciError

  const instanceByBooking = new Map<string, string>()
  for (const ci of instances ?? []) {
    if (ci.booking_id && !instanceByBooking.has(ci.booking_id)) instanceByBooking.set(ci.booking_id, ci.id)
  }

  return missed.map((b) => ({
    id: b.id,
    bookingNumber: b.booking_number ?? '',
    customerName: b.customer_name ?? '',
    vehicleName: b.vehicle_name ?? '',
    pickupAt: b.pickup_at,
    returnAt: b.return_at ?? null,
    checklistInstanceId: instanceByBooking.get(b.id) ?? null,
  }))
}
