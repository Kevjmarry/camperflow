import type { SupabaseClient } from '@supabase/supabase-js'

// One way to change a client's name, e-mail and phone (Contacts list edit, Kevin 2026-12-14): the
// client row, then the copies on their bookings that aren't finished yet, as the profile does.
// Runs under the staff member's RLS and is scoped to their company.

export interface ContactFields { full_name: string; email: string; phone: string }
export type SaveContactError = 'name_required' | 'email_invalid' | 'too_long' | 'failed'

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function checkContact(f: ContactFields): SaveContactError | null {
  const name = f.full_name.trim(), email = f.email.trim(), phone = f.phone.trim()
  if (!name) return 'name_required'
  if (name.length > 200 || email.length > 254 || phone.length > 20) return 'too_long'
  if (email && !EMAIL_RE.test(email)) return 'email_invalid'
  return null
}

export async function saveContact(
  supabase: SupabaseClient, companyId: string, id: string, f: ContactFields,
): Promise<{ ok: true; saved: { full_name: string; email: string | null; phone: string | null } } | { ok: false; error: SaveContactError }> {
  const bad = checkContact(f)
  if (bad) return { ok: false, error: bad }
  const saved = { full_name: f.full_name.trim(), email: f.email.trim() || null, phone: f.phone.trim() || null }
  const { error } = await supabase.from('customers').update(saved).eq('id', id).eq('company_id', companyId)
  if (error) return { ok: false, error: 'failed' }
  await supabase.from('bookings')
    .update({ customer_name: saved.full_name, customer_email: saved.email, customer_phone: saved.phone ?? '' })
    .eq('customer_id', id).eq('company_id', companyId).neq('status', 'completed')
  return { ok: true, saved }
}
