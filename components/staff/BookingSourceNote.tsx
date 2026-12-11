'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import { sourceLabel } from '@/lib/widget/attribution'

// Where a booking's widget request came from (migration 158): read from the request the booking
// was confirmed from. Shows nothing for other bookings or requests without a source.

export default function BookingSourceNote({ companyId, requestId }: { companyId: string; requestId: string | null }) {
  const t = useTranslations('staffRequests')
  const supabase = useMemo(() => createClient(), [])
  const [label, setLabel] = useState<string | null>(null)

  useEffect(() => {
    if (!requestId) return
    let alive = true
    supabase.from('booking_requests').select('attribution').eq('id', requestId).eq('company_id', companyId).maybeSingle()
      .then(({ data }) => {
        const s = sourceLabel((data as { attribution?: unknown } | null)?.attribution)
        if (alive) setLabel(s ? [s.channel, s.campaign, s.medium].filter(Boolean).join(' · ') : null)
      })
    return () => { alive = false }
  }, [supabase, companyId, requestId])

  if (!label) return null
  return (
    <p className="surface" data-testid="booking-source" style={{ margin: 0, padding: 'var(--space-3) var(--space-4)', fontSize: 14 }}>
      <span style={{ color: 'rgb(var(--muted))' }}>{t('source')}: </span>{label}
    </p>
  )
}
