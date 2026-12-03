'use client'

import { useEffect, useState } from 'react'
import { usePathname } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { useTheme } from '@/contexts/ThemeContext'

// Booking system PR 6: number of booking requests waiting for an answer, for the nav badge.
// Re-counted on every page change; scoped to the staff user's company (and RLS).
export function usePendingRequestCount(): number {
  const { company } = useTheme()
  const pathname = usePathname()
  const [count, setCount] = useState(0)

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
  }, [company?.id, pathname])

  return count
}
