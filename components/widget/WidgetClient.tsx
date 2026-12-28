'use client'

import { useState, useCallback, useEffect, useMemo, useRef, type CSSProperties } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import WidgetTimeline, { CLOSED_BG, CLOSED_BORDER, type WidgetVehicle, type WidgetBookingSlot, type WidgetBlockSlot } from './WidgetTimeline'
import WidgetCalendar from './WidgetCalendar'
import WidgetEnquirySection from './WidgetEnquirySection'
import WidgetSearch from './WidgetSearch'
import { lastBookableDate, stayIsFree, windowBlocks, withoutClosed } from '@/lib/widget/availability'
import { quote, type PricingData } from '@/lib/booking/pricing'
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
  /** With quiet: open the form (no scrolling), so the price shows while the guest stays on the calendar. */
  reveal?: boolean
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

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
  /** Gift vouchers on: the "Buy a gift voucher" link (in the timeline's top bar, else above the calendar). */
  voucherHref?: string | null
  /** Same-day changeover (return time before pickup time, Kevin 2026-12-28). */
  sameDayChangeover?: boolean
}

/** The guest's chosen sites, passed to the request form. */
export interface SiteChoice { pickupId: string; returnId: string }

export default function WidgetClient({
  tlVehicles: allTlVehicles, tlBookings, tlBlocks, companyTimezone,
  companyId, formVehicles: allFormVehicles, primaryColor, pricing: basePricing = null, requestOptions = null, initialDates = null,
  bookingMonths = 18, mode = 'calendar', testToken = null, locations = null, voucherHref = null,
  sameDayChangeover: changeover = true,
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
    () => [...tlBlocks, ...withoutClosed(windowBlocks(tlVehicles.map((v) => v.id), today, lastDate, pricing), tlBlocks.filter((b) => b.closed))],
    [tlBlocks, tlVehicles, today, lastDate, pricing],
  )
  // The request form asks this before it shows a price: booked, blocked or closed dates get no estimate.
  const isStayFree = useCallback((vehicleId: string, from: string, to: string) => {
    const local = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: companyTimezone })
    return stayIsFree([
      ...tlBookings.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.pickupAt), end: local(b.returnAt), booking: true })),
      ...allBlocks.filter((b) => b.vehicleId === vehicleId).map((b) => ({ start: local(b.startAt), end: local(b.endAt) })),
    ], from, to, changeover)
  }, [tlBookings, allBlocks, companyTimezone, changeover])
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
    /** Auto minimum stay (Kevin 2026-12-23): the earliest return day; later taps can only extend. */
    minReturn?: string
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

  // Shortest stay the price list allows from this pickup day (null: no price that day).
  const minNightsFor = useCallback((vehicleId: string, pickupDate: string): number | null => {
    if (!pricing) return 1
    let n = 1
    for (let i = 0; i < 5; i++) {
      const q = quote(pricing, { vehicleId, pickupDate, returnDate: addDays(pickupDate, n) })
      if (q.ok) return n
      if (q.reason === 'min_stay' && (q.minNights ?? 0) > n) { n = q.minNights!; continue }
      return null
    }
    return null
  }, [pricing])

  // Kevin 2026-12-23: tapping a pickup day selects the minimum stay straight away (the price shows);
  // a later day extends the trip, the pickup day again clears, an earlier day starts again.
  const handleDayClick = useCallback((vehicleId: string, dateStr: string) => {
    const r = rangeSelection
    if (r && r.vehicleId === vehicleId && dateStr === r.pickupDate) {
      clearDates()
      return
    }
    if (r && r.vehicleId === vehicleId && dateStr > r.pickupDate) {
      const ret = r.minReturn && dateStr < r.minReturn ? r.minReturn : dateStr
      if (ret === r.returnDate) return
      const newRange = { vehicleId, pickupDate: r.pickupDate, returnDate: ret, minReturn: r.minReturn }
      setRangeSelection(newRange)
      setPrefill(p => ({ vehicleId, pickupDate: r.pickupDate, returnDate: ret, seq: (p?.seq ?? 0) + 1, quiet: true, reveal: true }))
      return
    }

    // New pickup day: the minimum stay when those days are free, else just the pickup day
    // (the guest taps the return day; the form explains what is wrong).
    const n = minNightsFor(vehicleId, dateStr)
    const minReturn = n ? addDays(dateStr, n) : null
    if (minReturn && isStayFree(vehicleId, dateStr, minReturn)) {
      setRangeSelection({ vehicleId, pickupDate: dateStr, returnDate: minReturn, minReturn })
      setPrefill(p => ({ vehicleId, pickupDate: dateStr, returnDate: minReturn, seq: (p?.seq ?? 0) + 1, quiet: true, reveal: true }))
      return
    }
    setRangeSelection({ vehicleId, pickupDate: dateStr })
    setPrefill(p => ({ vehicleId, pickupDate: dateStr, returnDate: undefined, seq: (p?.seq ?? 0) + 1, quiet: true }))
  }, [rangeSelection, clearDates, minNightsFor, isStayFree])

  // Kevin 2026-12-25: at the shortest stay, a green arrow after the chosen days says it can be longer
  // (only when the next day is free too).
  const viewSelection = rangeSelection
    ? { ...rangeSelection, canExtend: !!(rangeSelection.returnDate && rangeSelection.minReturn && rangeSelection.returnDate === rangeSelection.minReturn
        && isStayFree(rangeSelection.vehicleId, rangeSelection.pickupDate, addDays(rangeSelection.returnDate, 1))) }
    : undefined
  // Hover (mouse): a light preview from the chosen days up to the day under the pointer.
  const [hover, setHover] = useState<{ vehicleId: string; date: string } | null>(null)
  const onDayHover = useCallback((vehicleId: string, date: string | null) => {
    setHover((h) => (date === null ? null : h && h.vehicleId === vehicleId && h.date === date ? h : { vehicleId, date }))
  }, [])
  const previewTo = (() => {
    const r = rangeSelection
    if (!r || !hover || hover.vehicleId !== r.vehicleId) return undefined
    const from = r.returnDate ?? r.pickupDate
    if (hover.date <= from || (r.minReturn && hover.date < r.minReturn)) return undefined
    return isStayFree(r.vehicleId, r.pickupDate, hover.date) ? hover.date : undefined
  })()
  // Dates typed in the form: highlight them in the calendar (no prefill back to the form, so no loop),
  // and move the timeline to them. Dates that came from a tap on the timeline don't move it.
  const rangeRef = useRef(rangeSelection)
  useEffect(() => { rangeRef.current = rangeSelection }, [rangeSelection])
  const [typedFrom, setTypedFrom] = useState<string | null>(null)
  // Phone: a van picked in the form moves the van picker above the calendar (Cowork 2026-12-26).
  const onFormVehicle = useCallback((vehicleId: string) => {
    if (tlVehicles.some((v) => v.id === vehicleId)) setPhoneVan((cur) => (cur === vehicleId ? cur : vehicleId))
  }, [tlVehicles])

  const onFormDates = useCallback((vehicleId: string, pickupDate: string, returnDate: string) => {
    const r = rangeRef.current
    if (r && r.pickupDate === pickupDate && r.returnDate === returnDate && (!vehicleId || r.vehicleId === vehicleId)) return
    setTypedFrom(pickupDate)
    if (vehicleId) setRangeSelection({ vehicleId, pickupDate, returnDate })
  }, [])

  const siteSelect: CSSProperties = { display: 'block', width: '100%', marginTop: 4, padding: '8px 10px', fontSize: 14, border: '1px solid #d1d5db', borderRadius: 6, background: '#fff', fontFamily: 'inherit' }
  const pickupRow = locations?.locations.find((l) => l.id === pickupSite)
  const returnRow = locations?.locations.find((l) => l.id === returnSite)

  // Kevin 2026-12-26: on the computer the link sits in the timeline's top bar, on the right.
  const timelineShown = tlVehicles.length > 0 && mode !== 'search' && !phone
  const voucherLink = voucherHref ? (
    <a href={voucherHref} data-testid="widget-voucher-link"
      style={{ fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-brand-text))', textDecoration: 'none', whiteSpace: 'nowrap' }}>
      🎁 {t('voucher.link')}
    </a>
  ) : null

  return (
    <>
      {voucherLink && !timelineShown && <div style={{ marginBottom: 16, textAlign: 'right' }}>{voucherLink}</div>}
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
        <p style={{ fontSize: 14, color: '#666' }}>{t('noVehicles')}</p>
      ) : mode === 'search' ? (
        <WidgetSearch vehicles={tlVehicles} bookings={tlBookings} blocks={allBlocks} companyTimezone={companyTimezone} sameDayChangeover={changeover}
          today={today} lastDate={lastDate} pricing={pricing}
          onChoose={(vehicleId, pickupDate, returnDate) => {
            setRangeSelection({ vehicleId, pickupDate, returnDate })
            setPrefill((p) => ({ vehicleId, pickupDate, returnDate, seq: (p?.seq ?? 0) + 1 }))
          }} />
      ) : phone ? (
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
            sameDayChangeover={changeover}
            vehicleBlocks={allBlocks}
            companyTimezone={companyTimezone}
            onDayClick={handleDayClick}
            rangeSelection={viewSelection}
            bookingMonths={bookingMonths}
            previewTo={previewTo}
            onDayHover={onDayHover}
            onClear={rangeSelection ? clearDates : undefined}
          />
        </>
      ) : (
        <WidgetTimeline
          vehicles={tlVehicles}
          bookings={tlBookings}
          sameDayChangeover={changeover}
          vehicleBlocks={allBlocks}
          companyTimezone={companyTimezone}
          onDayClick={handleDayClick}
          rangeSelection={viewSelection}
          daysForward={daysForward}
          scrollToDate={typedFrom ?? firstFreeDay}
          previewTo={previewTo}
          onDayHover={onDayHover}
          onClear={rangeSelection ? clearDates : undefined}
          headerLink={voucherLink}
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
          {tlBlocks.some((b) => b.closed) && (
            <div data-testid="legend-closed" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
              <div style={{ width: 16, height: 16, borderRadius: 4, flexShrink: 0, background: CLOSED_BG, border: CLOSED_BORDER }} />
              {t('legend.closed')}
            </div>
          )}
          <div data-testid="legend-selected" style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: '#555' }}>
            <div style={{ width: 16, height: 16, borderRadius: 4, flexShrink: 0, background: 'rgb(var(--wt-select, 21 128 61))' }} />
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

      {/* Both days chosen: how to change them (clearing is the "× Clear dates" chip above the calendar). */}
      {rangeSelection?.returnDate && mode !== 'search' && (
        <p data-testid="widget-start-again" style={{ margin: '6px 0 0', fontSize: 12, color: '#4b5563' }}>
          {rangeSelection.minReturn && rangeSelection.returnDate === rangeSelection.minReturn ? t('autoMinHint') : t('changeHint')}
        </p>
      )}

      {/* After the first tap: say what to do next instead of scrolling away from the calendar. */}
      {rangeSelection && !rangeSelection.returnDate && (
        <p role="status" aria-live="polite" data-testid="widget-pick-return"
          style={{ margin: '12px 0 0', fontSize: 14, fontWeight: 600, color: 'rgb(var(--wt-brand-text))' }}>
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
        onVehicleChange={phone && tlVehicles.length > 1 && mode !== 'search' ? onFormVehicle : undefined}
      />
    </>
  )
}
