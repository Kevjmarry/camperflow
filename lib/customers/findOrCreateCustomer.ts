import type { SupabaseClient } from '@supabase/supabase-js'
import { isPlaceholderName, isPlaceholderPhone } from './placeholders'

// The client record (customers) for a booking, same company only: matched on e-mail
// (case-insensitive), else name + phone; otherwise created when there is an e-mail or phone.
// Same rules as confirm_booking_request (migration 156) and Import. Never throws: null when
// nothing could be matched or created, and the booking is then saved without a client.
// Placeholder data ("Unknown guest", +421 000 000 000) never matches or creates a client.

export async function findOrCreateCustomer(
  supabase: SupabaseClient,
  companyId: string,
  fullName: string | null | undefined,
  phone: string | null | undefined,
  email: string | null | undefined,
  parts?: { first?: string | null; last?: string | null }, // 216: exact first name / surname when known
): Promise<string | null> {
  const name = fullName?.trim() && !isPlaceholderName(fullName) ? fullName.trim() : null
  const tel = phone?.trim() && !isPlaceholderPhone(phone) ? phone.trim() : null
  const mail = email?.trim().toLowerCase() || null
  if (!companyId || (!mail && !tel)) return null
  try {
    if (mail) {
      const { data } = await supabase.from('customers').select('id')
        .eq('company_id', companyId).ilike('email', mail.replace(/[\%_]/g, (c) => `\${c}`))
        .order('created_at').limit(1)
      if (data?.[0]?.id) return data[0].id as string
    }
    if (name && tel) {
      const { data } = await supabase.from('customers').select('id')
        .eq('company_id', companyId).eq('full_name', name).eq('phone', tel)
        .order('created_at').limit(1)
      if (data?.[0]?.id) return data[0].id as string
    }
    const { data: created, error } = await supabase.from('customers')
      .insert({ company_id: companyId, full_name: name, email: mail, phone: tel,
        ...(name && parts?.last?.trim() ? { first_name: parts.first?.trim() || null, last_name: parts.last.trim() } : {}) })
      .select('id').single()
    if (error || !created) return null
    return created.id as string
  } catch {
    return null
  }
}
