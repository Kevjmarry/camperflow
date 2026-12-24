'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { sharedCount } from './sharedCount'

// Staff availability (177): staff blocks waiting for a manager, for the menu badge (managers only;
// for other staff RLS shows just their own rows, so the count is not used). Re-counted on page change.
export function usePendingTimeOffCount(enabled: boolean): number {
  const { company } = useTheme()
  const pathname = usePathname()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!enabled || !company?.id) { setCount(0); return }
    let cancelled = false
    const companyId = company.id
    // Shared with the other menu, re-asked at most every 30 s (Kevin 2026-12-24).
    sharedCount(`timeoff:${companyId}`, () => createClient()
      .from('staff_unavailability')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('status', 'pending')
      .gte('end_date', new Date().toLocaleDateString('en-CA'))
      .then(({ count: n }) => n ?? 0))
      .then((n) => { if (!cancelled) setCount(n) })
    return () => { cancelled = true }
  }, [enabled, company?.id, pathname])

  return count
}
