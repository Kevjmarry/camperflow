'use client'

import { useState } from 'react'
import { useLocale, useTranslations } from 'next-intl'
import type { WidgetVehicle, WidgetBookingSlot, WidgetBlockSlot } from './WidgetTimeline'
import { quote, formatMoney, type PricingData } from '@/lib/booking/pricing'
import { stayIsFree } from '@/lib/widget/availability'
import { postWidgetEvent } from '@/lib/widget/events'

// Search embed (?mode=search, migration 176): the guest picks dates first, then sees which vans are
// free for them (with the price when the company shows prices) and requests one. Posts search_done
// to the embedding page with the dates and how many vans are free.

interface Props {
  vehicles: WidgetVehicle[]
  bookings: WidgetBookingSlot[]
  blocks: WidgetBlockSlot[]
  companyTimezone: string
  today: string
  lastDate: string
  pricing: PricingData | null
  onChoose: (vehicleId: string, pickupDate: string, returnDate: string) => void
  /** Same-day changeover (Kevin 2026-12-28); see sameDayChangeover() in lib/widget/availability. */
  sameDayChangeover?: boolean
}

const INPUT: React.CSSProperties = {
  width: '100%', padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6,
  fontFamily: 'inherit', color: '#282828', background: '#fff', boxSizing: 'border-box',
}

export default function WidgetSearch({ vehicles, bookings, blocks, companyTimezone, today, lastDate, pricing, onChoose, sameDayChangeover = true }: Props) {
  const t = useTranslations('widget')
  const locale = useLocale()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [searched, setSearched] = useState<{ from: string; to: string } | null>(null)
  const [error, setError] = useState('')
  const local = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: companyTimezone })

  const rangesFor = (vehicleId: string) => [
    ...bookings.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.pickupAt), end: local(b.returnAt), booking: true })),
    ...blocks.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.startAt), end: local(b.endAt) })),
  ]

  const results = searched ? vehicles.map((v) => {
    const free = stayIsFree(rangesFor(v.id), searched.from, searched.to, sameDayChangeover)
    // Same price as the form: the returning-guest % too (audit 2026-12-27).
    const q = pricing ? quote(pricing, { vehicleId: v.id, pickupDate: searched.from, returnDate: searched.to, discountPercent: pricing.rebook?.percent ?? null, autoDiscounts: true }) : null
    const minStay = q && !q.ok && q.reason === 'min_stay' ? q.minNights ?? null : null
    return { v, free: free && (!q || q.ok), total: q?.ok ? q.total : null, minStay }
  }) : []

  const search = () => {
    setError('')
    if (!from || !to || to <= from) { setError(t('search.errorDates')); return }
    if (from < today || from > lastDate) { setError(t('search.errorWindow')); return }
    setSearched({ from, to })
    const n = vehicles.filter((v) => {
      const q = pricing ? quote(pricing, { vehicleId: v.id, pickupDate: from, returnDate: to }) : null
      return stayIsFree(rangesFor(v.id), from, to, sameDayChangeover) && (!q || q.ok)
    }).length
    postWidgetEvent('search_done', { from, to, results: n })
  }

  return (
    <div data-testid="widget-search" style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ flex: '1 1 150px', fontSize: 13, fontWeight: 500, color: '#374151' }}>
          {t('enquiry.pickupLabel')}
          <input type="date" data-testid="widget-search-from" min={today} max={lastDate} value={from} style={INPUT}
            onChange={(e) => { setFrom(e.target.value); if (to && e.target.value >= to) setTo('') }} />
        </label>
        <label style={{ flex: '1 1 150px', fontSize: 13, fontWeight: 500, color: '#374151' }}>
          {t('enquiry.returnLabel')}
          <input type="date" data-testid="widget-search-to" min={from || today} value={to} style={INPUT} onChange={(e) => setTo(e.target.value)} />
        </label>
        <button type="button" data-testid="widget-search-go" onClick={search}
          style={{ padding: '9px 20px', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-on-brand))', background: 'rgb(var(--wt-brand))', border: 'none', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}>
          {t('search.go')}
        </button>
      </div>
      {error && <p role="alert" data-testid="widget-search-error" style={{ margin: 0, fontSize: 13, color: '#b91c1c' }}>{error}</p>}
      {searched && (
        <ul data-testid="widget-search-results" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {results.map(({ v, free, total, minStay }) => (
            <li key={v.id} data-testid={`widget-search-result-${v.id}`} data-free={free ? 'true' : 'false'}
              style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 14px', border: '1px solid #e5e7eb', borderRadius: 8, opacity: free ? 1 : 0.6 }}>
              <div style={{ flex: 1, minWidth: 160 }}>
                <div style={{ fontWeight: 600, fontSize: 14 }}>{v.name}</div>
                <div style={{ fontSize: 13, color: free ? '#15803d' : '#6b7280' }}>
                  {free
                    ? (total != null && pricing ? t('search.freeFor', { total: formatMoney(total, pricing.currency, locale) }) : t('search.free'))
                    : minStay ? t('search.minStay', { n: minStay }) : t('search.taken')}
                </div>
              </div>
              {free && (
                <button type="button" data-testid={`widget-search-choose-${v.id}`} onClick={() => onChoose(v.id, searched.from, searched.to)}
                  style={{ padding: '8px 16px', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-on-brand))', background: 'rgb(var(--wt-brand))', border: 'none', borderRadius: 6, cursor: 'pointer', fontFamily: 'inherit' }}>
                  {t('search.choose')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
