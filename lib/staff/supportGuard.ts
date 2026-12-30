import type { SupabaseClient } from '@supabase/supabase-js'

// Support access (migration 232): CamperFlow support works inside a customer company as a
// "CamperFlow support" staff row (is_support). It can't use billing, Stripe, account export or
// staff invites; the API routes for those ask this first. Errors count as "not support".
export async function isSupportSession(supabase: SupabaseClient<any>, userId: string): Promise<boolean> {
  const { data, error } = await supabase.from('staff_profiles').select('is_support').eq('auth_user_id', userId).maybeSingle()
  return !error && data?.is_support === true
}
