'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Booking system PR 6: number of booking requests waiting for an answer, for the nav badge.
// Re-counted on every page change and when a request is answered on the page (REQUESTS_CHANGED);
// scoped to the staff user's company (and RLS).
export const REQUESTS_CHANGED = 'cf-requests-changed'

export function usePendingRequestCount(): number {
  const { company } = useTheme()
  const pathname = usePathname()
  const [count, setCount] = useState(0)
  const [tick, setTick] = useState(0)

  useEffect(() => {
    const bump = () => setTick((n) => n + 1)
    window.addEventListener(REQUESTS_CHANGED, bump)
    return () => window.removeEventListener(REQUESTS_CHANGED, bump)
  }, [])

  useEffect(() => {
    if (!company?.id) return
    let cancelled = false
    createClient()
      .from('booking_requests')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', company.id)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString())
      .then(({ count: n }) => { if (!cancelled) setCount(n ?? 0) })
    return () => { cancelled = true }
  }, [company?.id, pathname, tick])

  return count
}
