'use client'

import { useState, useCallback, useEffect, useMemo } from 'react'
import { useTranslations } from 'next-intl'
import WidgetTimeline, { type WidgetVehicle, type WidgetBookingSlot, type WidgetBlockSlot } from './WidgetTimeline'
import WidgetCalendar from './WidgetCalendar'
import WidgetEnquirySection from './WidgetEnquirySection'
import WidgetSearch from './WidgetSearch'
import { lastBookableDate, windowBlocks } from '@/lib/widget/availability'
import type { PricingData } from '@/lib/booking/pricing'
import type { RequestOptions } from '@/lib/booking/requestOptions'
import { postWidgetEvent } from '@/lib/widget/events'
import { ATTRIBUTION_MESSAGE, attributionFromSearch, cleanAttribution, setAttribution } from '@/lib/widget/attribution'

export interface DayPrefill {
  vehicleId: string
  pickupDate: string
  returnDate?: string
  seq: number
  /** Set for the ?from=&to= preselection on load: open the form without scrolling or focusing. */
  quiet?: boolean
}

interface FormVehicle {
  id: string
  name: string
  registration: string
}

interface Props {
  tlVehicles: WidgetVehicle[]
  tlBookings: WidgetBookingSlot[]
  tlBlocks: WidgetBlockSlot[]
  companyTimezone: string
  companyId: string
  formVehicles: FormVehicle[]
  primaryColor: string
  pricing?: PricingData | null
  requestOptions?: RequestOptions | null
  /** ?from=&to= preselection, already checked on the server. */
  initialDates?: { from: string; to: string } | null
  /** Booking window in months (176, company setting, default 18). */
  bookingMonths?: number
  /** ?mode=search: dates first, then the vans free for them (176). */
  mode?: 'calendar' | 'search'
  /** Valid staff test link (176): requests are marked TEST and not emailed. */
  testToken?: string | null
}

export default function WidgetClient({
  tlVehicles, tlBookings, tlBlocks, companyTimezone,
  companyId, formVehicles, primaryColor, pricing = null, requestOptions = null, initialDates = null,
  bookingMonths = 18, mode = 'calendar', testToken = null,
}: Props) {
  const t = useTranslations('widget')
  // Booking window (176): days after it, and days a van has no price for, show as unavailable.
  const today = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: companyTimezone }), [companyTimezone])
  const lastDate = useMemo(() => lastBookableDate(today, bookingMonths), [today, bookingMonths])
  const allBlocks = useMemo(
    () => [...tlBlocks, ...windowBlocks(tlVehicles.map((v) => v.id), today, lastDate, pricing)],
    [tlBlocks, tlVehicles, today, lastDate, pricing],
  )
  const daysForward = Math.round((Date.parse(`${lastDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) + 2
  // Phones: one van at a time in a month calendar instead of the wide timeline.
  const [phone, setPhone] = useState(false)
  const [phoneVan, setPhoneVan] = useState(tlVehicles[0]?.id ?? '')
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 640px)')
    const on = () => setPhone(mq.matches)
    on()
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  // Timeline: open on the first day any van is free.
  const firstFreeDay = useMemo(() => {
    const local = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: companyTimezone })
    const ranges = [...tlBookings.map((b) => ({ v: b.vehicleId, s: local(b.pickupAt), e: local(b.returnAt) })),
      ...allBlocks.map((b) => ({ v: b.vehicleId, s: local(b.startAt), e: local(b.endAt) }))]
    for (let i = 0; i < daysForward; i++) {
      const d = new Date(Date.parse(`${today}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10)
      if (tlVehicles.some((v) => !ranges.some((r) => r.v === v.id && d >= r.s && d < r.e))) return d
    }
    return today
  }, [tlBookings, allBlocks, tlVehicles, today, daysForward, companyTimezone])
  // One van shown: the preselected dates are that van's range. Several: the guest picks the van.
  const singleVehicleId = tlVehicles.length === 1 ? tlVehicles[0].id : formVehicles.length === 1 ? formVehicles[0].id : ''
  const [prefill, setPrefill] = useState<DayPrefill | null>(() => initialDates
    ? { vehicleId: singleVehicleId, pickupDate: initialDates.from, returnDate: initialDates.to, seq: 1, quiet: true }
    : null)
  const [rangeSelection, setRangeSelection] = useState<{
    vehicleId: string
    pickupDate: string
    returnDate?: string
  } | null>(() => initialDates && singleVehicleId
    ? { vehicleId: singleVehicleId, pickupDate: initialDates.from, returnDate: initialDates.to }
    : null)

  // Booking-step event for the embedding page (lib/widget/events.ts). Before it: the request's
  // source (158) from cf_ parameters, or from the parent page once its visitor consents
  // (widget.js answers widget_opened with it). Kept in memory only.
  useEffect(() => {
    setAttribution(attributionFromSearch(window.location.search))
    const onMessage = (e: MessageEvent) => {
      if (e.source !== window.parent || window.parent === window) return
      const d = e.data as { type?: unknown; attribution?: unknown } | null
      if (d && d.type === ATTRIBUTION_MESSAGE) setAttribution(cleanAttribution(d.attribution))
    }
    window.addEventListener('message', onMessage)
    postWidgetEvent('widget_opened', initialDates ? { vehicleId: singleVehicleId || undefined, ...initialDates } : {})
    return () => window.removeEventListener('message', onMessage)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const handleDayClick = useCallback((vehicleId: string, dateStr: string) => {
    // Second click: same vehicle, no return date yet, clicked day is strictly later
    if (
      rangeSelection !== null &&
      rangeSelection.vehicleId === vehicleId &&
      rangeSelection.returnDate === undefined &&
      dateStr > rangeSelection.pickupDate
    ) {
      const newRange = { vehicleId, pickupDate: rangeSelection.pickupDate, returnDate: dateStr }
      setRangeSelection(newRange)
      setPrefill(p => ({ ...newRange, seq: (p?.seq ?? 0) + 1 }))
      return
    }

    // First click, different vehicle, or reset: fill the pickup date quietly so the guest can tap the
    // return date next; the form opens and scrolls into view only after the second tap (Epic, 2026-12-13).
    const newRange = { vehicleId, pickupDate: dateStr }
    setRangeSelection(newRange)
    setPrefill(p => ({ vehicleId, pickupDate: dateStr, returnDate: undefined, seq: (p?.seq ?? 0) + 1, quiet: true }))
  }, [rangeSelection])

  return (
    <>
      {tlVehicles.length === 0 ? (
        <p style={{ fontSize: 14, color: '#888' }}>{t('noVehicles')}</p>
      ) : mode === 'search' ? (
        <WidgetSearch vehicles={tlVehicles} bookings={tlBookings} blocks={allBlocks} companyTimezone={companyTimezone}
          today={today} lastDate={lastDate} pricing={pricing}
          onChoose={(vehicleId, pickupDate, returnDate) => {
            setRangeSelection({ vehicleId, pickupDate, returnDate })
            setPrefill((p) => ({ vehicleId, pickupDate, returnDate, seq: (p?.seq ?? 0) + 1 }))
          }} />
      ) : tlVehicles.length === 1 || phone ? (
        <>
          {tlVehicles.length > 1 && (
            <label style={{ display: 'block', marginBottom: 12, fontSize: 13, fontWeight: 500, color: '#374151' }}>
              {t('phoneVan')}
              <select data-testid="widget-phone-van" value={phoneVan} onChange={(e) => setPhoneVan(e.target.value)}
                style={{ display: 'block', width: '100%', marginTop: 4, padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', fontFamily: 'inherit' }}>
                {tlVehicles.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
              </select>
            </label>
          )}
          <WidgetCalendar
            key={tlVehicles.length === 1 ? tlVehicles[0].id : phoneVan}
            vehicle={tlVehicles.find((v) => v.id === phoneVan) ?? tlVehicles[0]}
            bookings={tlBookings}
            vehicleBlocks={allBlocks}
            companyTimezone={companyTimezone}
            onDayClick={handleDayClick}
            rangeSelection={rangeSelection ?? undefined}
            bookingMonths={bookingMonths}
          />
        </>
      ) : (
        <WidgetTimeline
          vehicles={tlVehicles}
          bookings={tlBookings}
          vehicleBlocks={allBlocks}
          companyTimezone={companyTimezone}
          onDayClick={handleDayClick}
          rangeSelection={rangeSelection ?? undefined}
          daysForward={daysForward}
          scrollToDate={firstFreeDay}
        />
      )}

      {/* Legend — below calendar/timeline, above enquiry button */}
      {tlVehicles.length > 0 && mode !== 'search' && (
        <div style={{ display: 'flex', gap: 20, marginTop: 16, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
            <div style={{ width: 16, height: 16, borderRadius: 4, border: '1.5px solid #ddd', background: '#fff', flexShrink: 0 }} />
            {t('legend.available')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
            <div style={{
              width: 16, height: 16, borderRadius: 4, flexShrink: 0,
              background: 'rgb(var(--wt-brand) / 0.75)',
              border: '1px solid rgb(var(--wt-brand) / 0.90)',
            }} />
            {t('legend.booked')}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
            <div style={{ width: 16, height: 16, borderRadius: 4, flexShrink: 0, background: 'rgb(220 38 38 / 0.22)', border: '1px solid rgb(220 38 38 / 0.55)' }} />
            {t('legend.unavailable')}
          </div>
        </div>
      )}

      {/* After the first tap: say what to do next instead of scrolling away from the calendar. */}
      {rangeSelection && !rangeSelection.returnDate && (
        <p role="status" aria-live="polite" data-testid="widget-pick-return"
          style={{ margin: '12px 0 0', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-brand))' }}>
          {t('pickReturn')}
        </p>
      )}

      <WidgetEnquirySection
        companyId={companyId}
        vehicles={formVehicles}
        primaryColor={primaryColor}
        prefill={prefill}
        pricing={pricing}
        requestOptions={requestOptions}
        testToken={testToken}
      />
    </>
  )
}
