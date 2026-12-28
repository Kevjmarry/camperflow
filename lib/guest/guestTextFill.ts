import type { SupabaseClient } from '@supabase/supabase-js'
import { fillGuestText, guestTextValues } from '@/lib/guest/guestTexts'
import { guestCompanyContacts } from '@/lib/guest/companyContacts'

// Guest pages (pickup, return, trip pack): fill the live placeholders of the company's guest texts
// (item 31). Reads only columns anon may read (migrations 085, 091, 169); scoped to one company.
// Settings audit fix 5: with the guest's booking code + secret token, {deposit} is the booked van's
// own deposit when it has one (get_guest_payments, token-checked, migration 191).
export async function guestTextFiller(supabase: SupabaseClient, companyId: string | null | undefined, locale: string,
  access?: { code: string; token: string | null }) {
  if (!companyId) return (text: string | null | undefined) => fillGuestText(text, {})
  const [s, c, gp] = await Promise.all([
    supabase.from('company_settings')
      .select('pickup_time, dropoff_time, map_link, contact_phone, driver_min_licence_years, deposit_amount, booking_currency, deposit_return_days, deposit_return_working_days')
      .eq('id', companyId).maybeSingle(),
    guestCompanyContacts(supabase, companyId, access?.code, access?.token).then((data) => ({ data })),
    access?.token ? supabase.rpc('get_guest_payments', { p_code: access.code, p_token: access.token }) : Promise.resolve({ data: null }),
  ])
  const vanDeposit = (gp.data as { deposit?: { amount?: number | string | null } | null } | null)?.deposit?.amount
  const st = (s.data ?? {}) as Record<string, unknown>
  const co = (c.data ?? {}) as Record<string, unknown>
  const values = guestTextValues({
    pickup_time: st.pickup_time as string | null,
    dropoff_time: st.dropoff_time as string | null,
    map_link: st.map_link as string | null,
    phone: (st.contact_phone as string | null) || (co.contact_phone as string | null),
    address: co.address as string | null,
    driver_min_licence_years: st.driver_min_licence_years as number | null,
    deposit_amount: vanDeposit != null ? Number(vanDeposit) : st.deposit_amount as number | null,
    booking_currency: st.booking_currency as string | null,
    deposit_return_days: st.deposit_return_days as number | null,
    deposit_return_working_days: st.deposit_return_working_days as boolean | null,
  }, locale)
  return (text: string | null | undefined) => fillGuestText(text, values)
}
