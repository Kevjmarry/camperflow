import type { SupabaseClient } from '@supabase/supabase-js'
import { applySelection } from '@/lib/booking/bookingExtras'

// After a request becomes a booking: the requested package / extras / fees as a price snapshot
// (114) and, when booked for a company (188), the company as the renter. Used by the instant
// booking webhook; every write is scoped to the request's company. Failures are reported, not fatal.
export async function requestFollowUp(supabase: SupabaseClient, requestId: string, companyId: string, bookingId: string) {
  const { data: req } = await supabase.from('booking_requests')
    .select('extras, package_id, adults, children, package_skip, guest_company, guest_name, guest_email, guest_phone')
    .eq('id', requestId).eq('company_id', companyId).maybeSingle()
  if (!req) return { extrasSaved: false, companyRenter: false }
  const snap = await applySelection(supabase, companyId, bookingId, {
    extras: (req.extras ?? {}) as Record<string, number>, packageId: (req.package_id as string | null) ?? null,
    adults: (req.adults as number | null) ?? null, children: (req.children as number | null) ?? null,
    packageSkip: Array.isArray(req.package_skip) ? (req.package_skip as string[]) : [],
  })
  if (!snap.ok) console.error('[requestFollowUp] extras snapshot failed', snap.error)
  let companyRenter = false
  const gc = (req.guest_company ?? null) as Record<string, string> | null
  if (gc?.name) {
    const { error } = await supabase.from('booking_renters').upsert({
      booking_id: bookingId, company_id: companyId, renter_type: 'company',
      company_name: gc.name, company_ico: gc.ico || null, company_dic: gc.dic || null, company_ic_dph: gc.ic_dph || null,
      represented_by: String(req.guest_name ?? '').trim().slice(0, 200) || null,
      email: String(req.guest_email ?? '').trim().toLowerCase() || null,
      phone: String(req.guest_phone ?? '').trim().slice(0, 50) || null,
    }, { onConflict: 'booking_id', ignoreDuplicates: true })
    companyRenter = !error
    if (error) console.error('[requestFollowUp] company renter failed', error)
  }
  return { extrasSaved: snap.ok, companyRenter }
}
