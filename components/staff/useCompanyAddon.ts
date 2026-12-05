'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Whether the staff user's company has an add-on active: enabled, and any trial not yet ended
// (company_has_addon, migration 111).
// null while loading. The database enforces add-ons itself (migration 101); this is for notices.
export function useCompanyAddon(addonKey: string): boolean | null {
  const { company } = useTheme()
  const [enabled, setEnabled] = useState<boolean | null>(null)

  useEffect(() => {
    if (!company?.id) return
    let cancelled = false
    createClient()
      .rpc('company_has_addon', { p_company_id: company.id, p_addon_key: addonKey })
      .then(({ data }) => { if (!cancelled) setEnabled(data === true) })
    return () => { cancelled = true }
  }, [company?.id, addonKey])

  return enabled
}
