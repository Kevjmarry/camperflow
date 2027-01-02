import { cache } from 'react'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { requestOnce } from '@/lib/server/requestOnce'

// Shared by the Operations loaders: the signed-in staff member's company and the company's time
// zone, read once per page render (cache) or once per wrapped route call (requestOnce), not once
// per loader (Kevin 2026-12-25, Cowork speed re-check). Same queries as before, RLS as before.

const profileOnce = cache((userId: string) =>
  requestOnce(`ops:profile:${userId}`, async () => {
    const supabase = await createClient()
    const { data } = await supabase.from('staff_profiles').select('company_id, profile_id, role, can_manage, can_handover, can_clean, can_mechanical, is_trainee').eq('auth_user_id', userId).maybeSingle()
    return (data ?? null) as { company_id: string; profile_id: string; role: string | null; can_manage: boolean | null; can_handover?: boolean | null; can_clean?: boolean | null; can_mechanical?: boolean | null; is_trainee?: boolean | null } | null
  }))

// `supabase` is kept in the signature so callers read like the query they replace.
export function opsProfile(_supabase: SupabaseClient, userId: string) {
  return profileOnce(userId)
}

const timezoneOnce = cache((companyId: string) =>
  requestOnce(`ops:tz:${companyId}`, async () => {
    const supabase = await createClient()
    const { data } = await supabase.from('company_settings').select('company_timezone').eq('id', companyId).maybeSingle()
    return (data ?? null) as { company_timezone: string | null } | null
  }))

/** Manager (admin or can_manage) or not: cleaners and mechanics get a shorter Operations page
 *  without guest names, phones or money (Kevin 2027-01-01). Signed out: not a manager. */
// handovers (246, "Can do handovers"): staff without it don't see handover and return rows; managers always do.
export async function opsViewer(): Promise<{ manager: boolean; handovers: boolean; profileId: string | null; companyId: string | null }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const p = user ? await profileOnce(user.id) : null
  const manager = !!p && (p.role === 'admin' || p.can_manage === true)
  return { manager, handovers: manager || (!!p && p.can_handover !== false), profileId: p?.profile_id ?? null, companyId: p?.company_id ?? null }
}

/** { data } like the query it replaces. */
export async function opsTimezoneRow(_supabase: SupabaseClient, companyId: string) {
  return { data: await timezoneOnce(companyId) }
}
