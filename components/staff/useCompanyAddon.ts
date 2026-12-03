'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Whether the staff user's company has an add-on enabled (company_addons, read under RLS).
// null while loading. The database enforces add-ons itself (migration 101); this is for notices.
export function useCompanyAddon(addonKey: string): boolean | null {
  const { company } = useTheme()
  const [enabled, setEnabled] = useState<boolean | null>(null)

  useEffect(() => {
    if (!company?.id) return
    let cancelled = false
    createClient()
      .from('company_addons')
      .select('enabled')
      .eq('company_id', company.id)
      .eq('addon_key', addonKey)
      .maybeSingle()
      .then(({ data }) => { if (!cancelled) setEnabled(data?.enabled === true) })
    return () => { cancelled = true }
  }, [company?.id, addonKey])

  return enabled
}
