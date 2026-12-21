'use client'

import { useState, useCallback, useEffect, useMemo, useRef, type CSSProperties } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import WidgetTimeline, { type WidgetVehicle, type WidgetBookingSlot, type WidgetBlockSlot } from './WidgetTimeline'
import WidgetCalendar from './WidgetCalendar'
import WidgetEnquirySection from './WidgetEnquirySection'
import WidgetSearch from './WidgetSearch'
import { lastBookableDate, stayIsFree, windowBlocks } from '@/lib/widget/availability'
import type { PricingData } from '@/lib/booking/pricing'
import type { RequestOptions } from '@/lib/booking/requestOptions'
import { postWidgetEvent } from '@/lib/widget/events'
import { ATTRIBUTION_MESSAGE, attributionFromSearch, cleanAttribution, setAttribution } from '@/lib/widget/attribution'
import { oneWayFee, returnSites, vanAtSite, type WidgetLocations } from '@/lib/locations/locations'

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
  /** Locations (194): set when the company has 2 or more active sites. */
  locations?: WidgetLocations | null
}

/** The guest's chosen sites, passed to the request form. */
export interface SiteChoice { pickupId: string; returnId: string }

export default function WidgetClient({
  tlVehicles: allTlVehicles, tlBookings, tlBlocks, companyTimezone,
  companyId, formVehicles: allFormVehicles, primaryColor, pricing: basePricing = null, requestOptions = null, initialDates = null,
  bookingMonths = 18, mode = 'calendar', testToken = null, locations = null,
}: Props) {
  const t = useTranslations('widget')
  const locale = useLocale()
  // Locations (194): pickup site first; only vans at that site are shown. Return at the same site
  // or at one with a one-way price; the fee joins the quote.
  const [pickupSite, setPickupSite] = useState(locations?.locations[0]?.id ?? '')
  const [returnSite, setReturnSite] = useState(locations?.locations[0]?.id ?? '')
  const returnOptions = useMemo(() => (locations && pickupSite ? returnSites(locations, pickupSite) : []), [locations, pickupSite])
  const tlVehicles = useMemo(
    () => (locations && pickupSite ? allTlVehicles.filter((v) => vanAtSite(locations, v.id, pickupSite)) : allTlVehicles),
    [locations, pickupSite, allTlVehicles],
  )
  const formVehicles = useMemo(
    () => (locations && pickupSite ? allFormVehicles.filter((v) => vanAtSite(locations, v.id, pickupSite)) : allFormVehicles),
    [locations, pickupSite, allFormVehicles],
  )
  const pricing = useMemo(
    () => (basePricing && locations && pickupSite && returnSite ? { ...basePricing, oneWayFee: oneWayFee(locations, pickupSite, returnSite) } : basePricing),
    [basePricing, locations, pickupSite, returnSite],
  )
  const siteChoice: SiteChoice | null = locations && pickupSite && returnSite ? { pickupId: pickupSite, returnId: returnSite } : null
  // Booking window (176): days after it, and days a van has no price for, show as unavailable.
  const today = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: companyTimezone }), [companyTimezone])
  const lastDate = useMemo(() => lastBookableDate(today, bookingMonths), [today, bookingMonths])
  const allBlocks = useMemo(
    () => [...tlBlocks, ...windowBlocks(tlVehicles.map((v) => v.id), today, lastDate, pricing)],
    [tlBlocks, tlVehicles, today, lastDate, pricing],
  )
  // The request form asks this before it shows a price: booked, blocked or closed dates get no estimate.
  const isStayFree = useCallback((vehicleId: string, from: string, to: string) => {
    const local = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: companyTimezone })
    return stayIsFree([
      ...tlBookings.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.pickupAt), end: local(b.returnAt) })),
      ...allBlocks.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.startAt), end: local(b.endAt) })),
    ], from, to)
  }, [tlBookings, allBlocks, companyTimezone])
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

  // Undo a wrong choice: empty the calendar and the form dates (Epic, 2026-12-21).
  const clearDates = useCallback(() => {
    setRangeSelection(null)
    setPrefill(p => ({ vehicleId: p?.vehicleId ?? '', pickupDate: '', returnDate: undefined, seq: (p?.seq ?? 0) + 1, quiet: true }))
  }, [])

  const handleDayClick = useCallback((vehicleId: string, dateStr: string) => {
    // Tapping the chosen pickup day again (no return yet) unselects it.
    if (
      rangeSelection !== null &&
      rangeSelection.vehicleId === vehicleId &&
      !rangeSelection.returnDate &&
      dateStr === rangeSelection.pickupDate
    ) {
      clearDates()
      return
    }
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
  }, [rangeSelection, clearDates])
  // Dates typed in the form: highlight them in the calendar (no prefill back to the form, so no loop),
  // and move the timeline to them. Dates that came from a tap on the timeline don't move it.
  const rangeRef = useRef(rangeSelection)
  useEffect(() => { rangeRef.current = rangeSelection }, [rangeSelection])
  const [typedFrom, setTypedFrom] = useState<string | null>(null)
  const onFormDates = useCallback((vehicleId: string, pickupDate: string, returnDate: string) => {
    const r = rangeRef.current
    if (r && r.pickupDate === pickupDate && r.returnDate === returnDate && (!vehicleId || r.vehicleId === vehicleId)) return
    setTypedFrom(pickupDate)
    if (vehicleId) setRangeSelection({ vehicleId, pickupDate, returnDate })
  }, [])

  const siteSelect: CSSProperties = { display: 'block', width: '100%', marginTop: 4, padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', fontFamily: 'inherit' }
  const pickupRow = locations?.locations.find((l) => l.id === pickupSite)
  const returnRow = locations?.locations.find((l) => l.id === returnSite)

  return (
    <>
      {locations && (
        <div data-testid="widget-sites" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12, marginBottom: 16 }}>
          <label style={{ fontSize: 13, fontWeight: 500, color: '#374151' }}>
            {t('sites.pickup')}
            <select data-testid="widget-site-pickup" value={pickupSite} style={siteSelect}
              onChange={(e) => {
                const id = e.target.value
                setPickupSite(id)
                // Keep the return site when it still works from here, else return where picked up.
                if (!returnSites(locations, id).some((l) => l.id === returnSite)) setReturnSite(id)
                setRangeSelection(null)
              }}>
              {locations.locations.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            {pickupRow?.address && <span style={{ display: 'block', fontSize: 12, fontWeight: 400, color: '#6b7280', marginTop: 4 }}>{pickupRow.address}</span>}
          </label>
          <label style={{ fontSize: 13, fontWeight: 500, color: '#374151' }}>
            {t('sites.return')}
            <select data-testid="widget-site-return" value={returnSite} style={siteSelect} onChange={(e) => setReturnSite(e.target.value)}>
              {returnOptions.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
            {returnSite !== pickupSite && returnRow?.address && <span style={{ display: 'block', fontSize: 12, fontWeight: 400, color: '#6b7280', marginTop: 4 }}>{returnRow.address}</span>}
          </label>
        </div>
      )}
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
          scrollToDate={typedFrom ?? firstFreeDay}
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
          <div data-testid="legend-selected" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
            <div style={{ width: 16, height: 16, borderRadius: 4, flexShrink: 0, background: 'rgb(var(--wt-select, 15 23 42))' }} />
            {t('legend.selected')}
          </div>
        </div>
      )}

      {/* Before the first tap: how to choose (Epic, 2026-12-21). */}
      {!rangeSelection && tlVehicles.length > 0 && mode !== 'search' && (
        <p data-testid="widget-pick-start" style={{ margin: '12px 0 0', fontSize: 13, color: '#374151' }}>
          {t('pickStart')}
        </p>
      )}

      {/* Both days chosen: van, dates and length in words, so the choice is never a guess. */}
      {rangeSelection?.returnDate && mode !== 'search' && (() => {
        const long = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
        const nights = Math.round((Date.parse(`${rangeSelection.returnDate}T00:00:00Z`) - Date.parse(`${rangeSelection.pickupDate}T00:00:00Z`)) / 86_400_000)
        const van = tlVehicles.find((v) => v.id === rangeSelection.vehicleId)?.name ?? ''
        const length = pricing?.unit === 'day' ? t('chosenDays', { count: nights + 1 }) : t('chosenNights', { count: nights })
        return (
          <p role="status" aria-live="polite" data-testid="widget-chosen"
            style={{ margin: '12px 0 0', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-text, 17 24 39))' }}>
            {[van, `${long(rangeSelection.pickupDate)} → ${long(rangeSelection.returnDate)}`, length].filter(Boolean).join(' · ')}
          </p>
        )
      })()}

      {/* Any day chosen: a way back, and how to start again by tapping. */}
      {rangeSelection && mode !== 'search' && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginTop: 6 }}>
          <button type="button" data-testid="widget-clear-dates" onClick={clearDates}
            style={{ padding: '6px 12px', fontSize: 13, fontWeight: 500, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', color: '#374151', cursor: 'pointer', fontFamily: 'inherit' }}>
            {t('clearDates')}
          </button>
          {rangeSelection.returnDate && (
            <span data-testid="widget-start-again" style={{ fontSize: 12, color: '#6b7280' }}>{t('startAgain')}</span>
          )}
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
        siteChoice={siteChoice}
        isStayFree={isStayFree}
        onDatesChange={onFormDates}
        followVehicleId={phone && tlVehicles.length > 1 && mode !== 'search' ? phoneVan : undefined}
      />
    </>
  )
}
