import type { SupabaseClient } from '@supabase/supabase-js'
import type { TimelineRequest } from '@/components/staff/operations/OperationsBookingTimeline'

/**
 * Pending widget requests still holding their dates, for the vehicle timeline (Bookings and
 * Operations). Read with the signed-in staff member's client (RLS: own company's requests) and
 * scoped by company_id. Decided or expired requests are left out.
 */
export async function loadTimelineRequests(supabase: SupabaseClient, companyId: string): Promise<TimelineRequest[]> {
  if (!companyId) return []
  const { data, error } = await supabase
    .from('booking_requests')
    .select('id, vehicle_id, pickup_date, return_date, guest_name, expires_at, vehicles(name)')
    .eq('company_id', companyId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString())
    .order('pickup_date', { ascending: true })
    .limit(200)
  if (error) return []
  return (data ?? []).map((r) => ({
    id: r.id as string,
    vehicleId: r.vehicle_id as string,
    pickupDate: r.pickup_date as string,
    returnDate: r.return_date as string,
    guestName: (r.guest_name as string) ?? '',
    expiresAt: r.expires_at as string,
    vehicleName: ((r.vehicles as { name?: string } | null)?.name) ?? '',
  }))
}
