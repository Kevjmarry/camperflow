import { cache } from 'react'
import { createClient } from '@/lib/supabase/server'
import { requestOnce } from '@/lib/server/requestOnce'

// The company's "now" for Operations, from the database clock (get_company_now, migration 063):
// company_settings.demo_frozen_date for the demo companies, the real time for everyone else.
// One clock for the whole app: Bookings, Condition and the database checks use the same one.
// (Replaces the DEMO_FROZEN_DATE env var, which froze Alpine only and could drift from the DB.)
//
// Usage: const today = await getDemoToday(companyId)
// Then derive todayStr, todayStart, todayEnd etc. from `today` instead of new Date().

/** Read once per request (React cache). */
const companyNowIso = cache((companyId: string): Promise<string | null> => requestOnce(`now:${companyId}`, async () => {
  try {
    const supabase = await createClient()
    const { data, error } = await supabase.rpc('get_company_now', { p_company_id: companyId })
    if (error || typeof data !== 'string') return null
    return Number.isNaN(new Date(data).getTime()) ? null : data
  } catch {
    return null
  }
}))

/** A fresh Date each call: callers shift it with setHours / setDate. */
export async function getDemoToday(companyId: string): Promise<Date> {
  const iso = companyId ? await companyNowIso(companyId) : null
  return iso ? new Date(iso) : new Date()
}
