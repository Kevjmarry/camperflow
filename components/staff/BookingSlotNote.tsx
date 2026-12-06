'use client'

import { useLocale, useTranslations } from 'next-intl'

// Guest portal PR 4 (migration 122): on the staff booking page, which times the guest chose
// themselves from the company's slots (and when). Hidden when the guest chose nothing.

export default function BookingSlotNote({ pickupAt, returnAt, pickupChosenAt, returnChosenAt }: {
  pickupAt: string | null; returnAt: string | null; pickupChosenAt: string | null; returnChosenAt: string | null
}) {
  const t = useTranslations('bookingSlots')
  const locale = useLocale()
  if (!pickupChosenAt && !returnChosenAt) return null
  const time = (iso: string | null) => (iso ? new Date(iso).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' }) : '')
  const when = (iso: string) => new Date(iso).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })
  return (
    <div className="surface" data-testid="booking-slot-note" style={{ padding: 'var(--space-4)', fontSize: 14, display: 'flex', flexDirection: 'column', gap: 4 }}>
      {pickupChosenAt && <span data-testid="booking-slot-note-pickup">{t('chosenPickup', { time: time(pickupAt), when: when(pickupChosenAt) })}</span>}
      {returnChosenAt && <span data-testid="booking-slot-note-return">{t('chosenReturn', { time: time(returnAt), when: when(returnChosenAt) })}</span>}
    </div>
  )
}
