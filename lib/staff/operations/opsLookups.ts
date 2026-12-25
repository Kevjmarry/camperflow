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
    const { data } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', userId).maybeSingle()
    return (data ?? null) as { company_id: string } | null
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

/** { data } like the query it replaces. */
export async function opsTimezoneRow(_supabase: SupabaseClient, companyId: string) {
  return { data: await timezoneOnce(companyId) }
}
