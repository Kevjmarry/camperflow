'use client'

import { useEffect, useMemo, useState } from 'react'
import { useTranslations } from 'next-intl'
import { createClient } from '@/lib/supabase/client'

// Under "Extra driver" in Trip details (Kevin #4): the drivers actually entered on the renter
// form, with a jump to that form. Scoped by company on top of RLS.
export default function BookingDriversHint({ bookingId, companyId, onEdit }: { bookingId: string; companyId: string; onEdit: () => void }) {
  const t = useTranslations('bookingDetail.tripDetails')
  const supabase = useMemo(() => createClient(), [])
  const [names, setNames] = useState<string[] | null>(null)

  useEffect(() => {
    let cancelled = false
    supabase.from('booking_drivers').select('full_name').eq('booking_id', bookingId).eq('company_id', companyId).order('position')
      .then(({ data }) => { if (!cancelled) setNames(((data ?? []) as { full_name: string | null }[]).map((d) => d.full_name ?? '').filter(Boolean)) })
    return () => { cancelled = true }
  }, [supabase, bookingId, companyId])

  if (names === null) return null
  return (
    <span data-testid="trip-drivers-hint" data-count={names.length} style={{ fontSize: '11px', color: 'rgb(var(--muted))', marginTop: '4px', display: 'block' }}>
      {names.length ? t('driversOnForm', { n: names.length, names: names.join(', ') }) : t('noDriversOnForm')}{' '}
      <button type="button" data-testid="trip-drivers-edit" onClick={onEdit}
        style={{ background: 'none', border: 'none', padding: 0, color: 'rgb(var(--primary))', cursor: 'pointer', textDecoration: 'underline', font: 'inherit' }}>
        {names.length ? t('editDrivers') : t('addDrivers')}
      </button>
    </span>
  )
}
