'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Whether the staff user's company has an add-on active: enabled, and any trial not yet ended
// (company_has_addon, migration 111).
// null while loading. The database enforces add-ons itself (migration 101); this is for notices.
// Speed (Kevin 2026-12-25): cards on one page (renter details, contract) ask the same question at
// once; they share one answer for 5 seconds per company and add-on (short: an add-on switched on
// elsewhere shows at once).
const shared = new Map<string, { at: number; answer: Promise<boolean> }>()
function askAddon(companyId: string, addonKey: string): Promise<boolean> {
  const key = `${companyId}:${addonKey}`
  const hit = shared.get(key)
  if (hit && Date.now() - hit.at < 5_000) return hit.answer
  const answer = (async () => {
    const { data, error } = await createClient().rpc('company_has_addon', { p_company_id: companyId, p_addon_key: addonKey })
    if (error) shared.delete(key)
    return data === true
  })()
  answer.catch(() => shared.delete(key))
  shared.set(key, { at: Date.now(), answer })
  return answer
}

export function useCompanyAddon(addonKey: string): boolean | null {
  const { company } = useTheme()
  const [enabled, setEnabled] = useState<boolean | null>(null)

  useEffect(() => {
    if (!company?.id) return
    let cancelled = false
    askAddon(company.id, addonKey)
      .then((on) => { if (!cancelled) setEnabled(on) })
    return () => { cancelled = true }
  }, [company?.id, addonKey])

  return enabled
}
