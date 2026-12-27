import type { SupabaseClient } from '@supabase/supabase-js'

// Audit 2026-12-27 (migrations 230/231): the company's address and phones are no longer public;
// a guest gets them with their booking code + secret token (or co-driver link). Before 230 is
// applied the function doesn't exist yet: then the old public read is used.
export interface GuestCompanyContacts {
  address: string | null
  contact_phone: string | null
  emergency_accident_phone_primary: string | null
  emergency_accident_phone_secondary: string | null
  emergency_breakdown_phone_primary: string | null
  emergency_breakdown_phone_secondary: string | null
}

const COLUMNS = 'address, contact_phone, emergency_accident_phone_primary, emergency_accident_phone_secondary, emergency_breakdown_phone_primary, emergency_breakdown_phone_secondary'

export async function guestCompanyContacts(
  supabase: SupabaseClient, companyId: string, code: string | null | undefined, token: string | null | undefined,
): Promise<GuestCompanyContacts | null> {
  if (code && token) {
    const { data, error } = await supabase.rpc('get_guest_company_contacts', { p_code: code, p_token: token })
    if (!error) return (data as GuestCompanyContacts | null) ?? null
  }
  const { data } = await supabase.from('companies').select(COLUMNS).eq('id', companyId).maybeSingle()
  return (data as GuestCompanyContacts | null) ?? null
}
