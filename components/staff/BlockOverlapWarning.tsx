'use client'

import { useLocale, useTranslations } from 'next-intl'
import type { BlockOverlap } from '@/lib/booking/vehicleBlockOverlap'

// Warning on the staff booking forms when the van is closed or blocked on the chosen dates.
// Saving needs "Book anyway" ticked, so it is always a deliberate choice.

export default function BlockOverlapWarning({ block, accepted, onAccept }: {
  block: BlockOverlap
  accepted: boolean
  onAccept: (v: boolean) => void
}) {
  const t = useTranslations('staff.bookingBlockWarning')
  const locale = useLocale()
  const fmt = (iso: string) => new Date(iso).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })
  // Blocks end at the next midnight (closedDays.ts): show the last blocked day, not the day after.
  const endShown = new Date(new Date(block.endAt).getTime() - 1).toISOString()
  const reason = block.label?.trim() || block.blockType || t('blocked')
  return (
    <div data-testid="block-overlap-warning" style={{
      padding: 'var(--space-3) var(--space-4)',
      background: 'rgb(var(--warning) / 0.1)',
      border: '1px solid rgb(var(--warning) / 0.3)',
      borderRadius: 'var(--radius)',
      fontSize: '14px',
      display: 'flex', flexDirection: 'column', gap: 'var(--space-2)',
    }}>
      <span style={{ color: 'rgb(var(--warning))' }}>
        {t('message', { from: fmt(block.startAt), to: fmt(endShown), reason })}
      </span>
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer', color: 'rgb(var(--text))' }}>
        <input type="checkbox" data-testid="block-overlap-accept" checked={accepted} onChange={(e) => onAccept(e.target.checked)} />
        {t('bookAnyway')}
      </label>
    </div>
  )
}
