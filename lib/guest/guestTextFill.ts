import type { SupabaseClient } from '@supabase/supabase-js'
import { fillGuestText, guestTextValues } from '@/lib/guest/guestTexts'

// Guest pages (pickup, return, trip pack): fill the live placeholders of the company's guest texts
// (item 31). Reads only columns anon may read (migrations 085, 091, 169); scoped to one company.
export async function guestTextFiller(supabase: SupabaseClient, companyId: string | null | undefined, locale: string) {
  if (!companyId) return (text: string | null | undefined) => fillGuestText(text, {})
  const [s, c] = await Promise.all([
    supabase.from('company_settings')
      .select('pickup_time, dropoff_time, map_link, contact_phone, driver_min_licence_years, deposit_amount, booking_currency, deposit_return_days, deposit_return_working_days')
      .eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('address, contact_phone').eq('id', companyId).maybeSingle(),
  ])
  const st = (s.data ?? {}) as Record<string, unknown>
  const co = (c.data ?? {}) as Record<string, unknown>
  const values = guestTextValues({
    pickup_time: st.pickup_time as string | null,
    dropoff_time: st.dropoff_time as string | null,
    map_link: st.map_link as string | null,
    phone: (st.contact_phone as string | null) || (co.contact_phone as string | null),
    address: co.address as string | null,
    driver_min_licence_years: st.driver_min_licence_years as number | null,
    deposit_amount: st.deposit_amount as number | null,
    booking_currency: st.booking_currency as string | null,
    deposit_return_days: st.deposit_return_days as number | null,
    deposit_return_working_days: st.deposit_return_working_days as boolean | null,
  }, locale)
  return (text: string | null | undefined) => fillGuestText(text, values)
}
