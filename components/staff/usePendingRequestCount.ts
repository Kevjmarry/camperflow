'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'
import { sharedCount } from './sharedCount'

// Booking system PR 6: number of booking requests waiting for an answer, for the nav badge.
// Re-counted on every page change and when a request is answered on the page (REQUESTS_CHANGED);
// scoped to the staff user's company (and RLS).
export const REQUESTS_CHANGED = 'cf-requests-changed'

export function usePendingRequestCount(): number {
  const { company } = useTheme()
  const pathname = usePathname()
  const [count, setCount] = useState(0)
  const [tick, setTick] = useState(0)
  // Shared with the other menu; a page change re-asks at most every 30 s, a change on the page at once.
  const [forceTick, setForceTick] = useState(0)

  useEffect(() => {
    const bump = () => { setForceTick((n) => n + 1); setTick((n) => n + 1) }
    window.addEventListener(REQUESTS_CHANGED, bump)
    return () => window.removeEventListener(REQUESTS_CHANGED, bump)
  }, [])

  useEffect(() => {
    if (!company?.id) return
    let cancelled = false
    const companyId = company.id
    sharedCount(`requests:${companyId}:${forceTick}`, () => createClient()
      .from('booking_requests')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', companyId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .then(({ count: n }) => n ?? 0))
      .then((n) => { if (!cancelled) setCount(n) })
    return () => { cancelled = true }
  }, [company?.id, pathname, tick, forceTick])

  return count
}
