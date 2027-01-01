import type { SupabaseClient } from '@supabase/supabase-js'

// Worker data limits (248, Kevin 2027-01-01). Staff pages read bookings through checked functions:
// the bookings and booking_requests tables are managers only. Managers and staff with
// "Can do handovers" get every column; other staff get the booking without guest details,
// prices, discounts or guest links. Filters, select and embeds work as on the table.

// The client types a set-returning function as "one row or many"; these are typed like a table read
// (many rows, columns from the select string). Count / head go in opts, not in select().
type TableSelect = ReturnType<SupabaseClient['from']>['select']
const rows = (supabase: SupabaseClient, fn: string, opts?: { count?: 'exact'; head?: boolean }) => {
  const builder = supabase.rpc(fn, {}, opts) as unknown as { select: (columns?: string) => unknown }
  return { select: ((columns?: string) => builder.select(columns)) as unknown as TableSelect }
}

/** The company's bookings (like from('bookings')). */
export const staffBookings = (supabase: SupabaseClient, opts?: { count?: 'exact'; head?: boolean }) =>
  rows(supabase, 'staff_bookings', opts)

/** The Operations list (like from('ops_bookings')). */
export const staffOpsBookings = (supabase: SupabaseClient, opts?: { count?: 'exact'; head?: boolean }) =>
  rows(supabase, 'staff_ops_bookings', opts)

/** Booking requests, for managers and handover staff (the contract reads the request's quote). */
export const staffBookingRequests = (supabase: SupabaseClient) => rows(supabase, 'staff_booking_requests')
