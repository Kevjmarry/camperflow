'use client'

import { useEffect, useMemo, useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'
import type { ArrivalDetails } from '@/lib/guest/tripInfo'

// Guest portal PR 2 (migration 120): the arrival details the guest sent, on the staff booking page.
// Read-only (RLS: staff of the booking's company). Hidden until the guest has sent something.

export default function BookingArrivalCard({ bookingId, companyId }: { bookingId: string; companyId: string }) {
  const t = useTranslations('bookingArrival')
  const tt = useTranslations('guestPortal.arrival.transports')
  const locale = useLocale()
  const supabase = useMemo(() => createClient(), [])
  const [row, setRow] = useState<ArrivalDetails | null>(null)

  useEffect(() => {
    let alive = true
    supabase.from('booking_arrival_details')
      .select('arrival_time, transport, transport_ref, needs_parking, note, updated_at')
      .eq('company_id', companyId).eq('booking_id', bookingId).maybeSingle()
      .then(({ data }) => { if (alive) setRow((data as ArrivalDetails | null) ?? null) })
    return () => { alive = false }
  }, [supabase, bookingId, companyId])

  if (!row) return null

  const line = (label: string, value: string, testId: string) => (
    <div style={{ display: 'flex', gap: 'var(--space-3)', fontSize: 14 }} data-testid={testId}>
      <span style={{ minWidth: 140, color: 'rgb(var(--muted))' }}>{label}</span>
      <span style={{ color: 'rgb(var(--text))', whiteSpace: 'pre-wrap' }}>{value}</span>
    </div>
  )

  return (
    <div className="surface" data-testid="booking-arrival" style={{ padding: 'var(--space-5)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      <h3 style={{ fontSize: '14px', fontWeight: 600, color: 'rgb(var(--muted))', marginBottom: 'var(--space-2)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        {t('title')}
      </h3>
      {row.arrival_time && line(t('time'), row.arrival_time.slice(0, 5), 'booking-arrival-time')}
      {row.transport && line(t('transport'), tt(row.transport) + (row.transport_ref ? ` · ${row.transport_ref}` : ''), 'booking-arrival-transport')}
      {line(t('parking'), row.needs_parking ? t('yes') : t('no'), 'booking-arrival-parking')}
      {row.note && line(t('note'), row.note, 'booking-arrival-note')}
      {row.updated_at && (
        <p style={{ margin: 0, fontSize: 12, color: 'rgb(var(--muted))' }}>
          {t('updated', { when: new Date(row.updated_at).toLocaleString(locale) })}
        </p>
      )}
    </div>
  )
}
