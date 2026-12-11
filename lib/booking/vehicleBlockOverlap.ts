import type { SupabaseClient } from '@supabase/supabase-js'

// Closed / blocked periods of a vehicle (vehicle_blocks: closed days, repairs, manual blocks) that
// overlap a booking's dates. Staff booking forms only WARN about these (a winter rental in a closed
// period can be deliberate); overlapping bookings stay a hard stop elsewhere.

export interface BlockOverlap {
  startAt: string
  endAt: string
  label: string | null
  blockType: string | null
}

/** First block of this vehicle (own company) overlapping [pickup, return), or null. */
export async function findBlockOverlap(
  supabase: SupabaseClient,
  companyId: string,
  vehicleId: string,
  pickupAt: string,
  returnAt: string,
): Promise<BlockOverlap | null> {
  const from = new Date(pickupAt)
  const to = new Date(returnAt)
  if (!companyId || !vehicleId || Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || to <= from) return null
  const { data, error } = await supabase
    .from('vehicle_blocks')
    .select('start_at, end_at, label, block_type')
    .eq('company_id', companyId)
    .eq('vehicle_id', vehicleId)
    .lt('start_at', to.toISOString())
    .gt('end_at', from.toISOString())
    .order('start_at')
    .limit(1)
  if (error || !data?.length) return null
  const b = data[0] as { start_at: string; end_at: string; label: string | null; block_type: string | null }
  return { startAt: b.start_at, endAt: b.end_at, label: b.label, blockType: b.block_type }
}
