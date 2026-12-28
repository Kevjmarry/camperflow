'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { useTranslations, useLocale } from 'next-intl'
import type { WidgetVehicle, WidgetBookingSlot, WidgetBlockSlot } from './WidgetTimeline'
import { CLOSED_BG } from './WidgetTimeline'

// Under this width only one month fits per row (months are 220–340 px wide with a 28 px gap).
const NARROW_PX = 560

interface RangeSelection {
  vehicleId: string
  pickupDate: string
  returnDate?: string
  /** At the shortest stay with the next day free: a green arrow invites a longer trip. */
  canExtend?: boolean
}

interface Props {
  vehicle: WidgetVehicle
  bookings: WidgetBookingSlot[]
  vehicleBlocks: WidgetBlockSlot[]
  companyTimezone: string
  onDayClick?: (vehicleId: string, dateStr: string) => void
  rangeSelection?: RangeSelection
  /** Booking window in months (176): guests can move month by month up to it. Default 2 (3 months shown, no paging). */
  bookingMonths?: number
  /** Mouse preview (Kevin 2026-12-23): days after the chosen ones up to this day are lightly marked. */
  previewTo?: string
  onDayHover?: (vehicleId: string, dateStr: string | null) => void
  /** Set while days are chosen: the "× Clear dates" chip in the bar above the months. */
  onClear?: () => void
  /** Same-day changeover (Kevin 2026-12-28): return on the day the next guest picks up, pick up on
   *  the day the last guest returns. Off: both days count as booked. */
  sameDayChangeover?: boolean
}

const DOW_MAP: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }

function toLocalDateStr(isoStr: string, tz: string): string {
  return new Date(isoStr).toLocaleDateString('en-CA', { timeZone: tz })
}

function buildMonthGrid(year: number, month: number, tz: string): (string | null)[][] {
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const firstDayStr = new Date(Date.UTC(year, month - 1, 1, 12))
    .toLocaleDateString('en-US', { timeZone: tz, weekday: 'short' })
  const firstDow = DOW_MAP[firstDayStr] ?? 0

  const cells: (string | null)[] = []
  for (let i = 0; i < firstDow; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push(`${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`)
  }
  while (cells.length % 7 !== 0) cells.push(null)

  const weeks: (string | null)[][] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  return weeks
}

export default function WidgetCalendar({
  vehicle, bookings, vehicleBlocks, companyTimezone, onDayClick, rangeSelection, bookingMonths = 2,
  previewTo, onDayHover, onClear, sameDayChangeover = true,
}: Props) {
  const t = useTranslations('widget')
  const locale = useLocale()
  const [mounted, setMounted] = useState(false)
  const [offset, setOffset] = useState<number | null>(null) // first shown month, counted from this month
  const [seenPickup, setSeenPickup] = useState(rangeSelection?.vehicleId === vehicle.id ? rangeSelection.pickupDate : undefined)
  // Narrow widget (phone-width embed): 3 months would stack into a ~1,200 px column, so show 1 and page.
  // Measured on the widget itself: in an iframe that is the embed's width, not the device's.
  const [narrow, setNarrow] = useState(false)
  const observer = useRef<ResizeObserver | null>(null)
  const rootRef = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    const check = () => setNarrow(el.clientWidth < NARROW_PX)
    check()
    observer.current = new ResizeObserver(check)
    observer.current.observe(el)
  }, [])
  useEffect(() => { setMounted(true) }, [])
  if (!mounted) return null

  // Derive locale-aware weekday headers (Mon-first, short format)
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(2024, 0, 1 + i))
  )

  const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: companyTimezone })

  const bookedRanges = bookings
    .filter(b => b.vehicleId === vehicle.id)
    .map(b => ({
      start: toLocalDateStr(b.pickupAt, companyTimezone),
      end:   toLocalDateStr(b.returnAt, companyTimezone),
    }))

  const blockedRanges = vehicleBlocks
    .filter(bl => bl.vehicleId === vehicle.id)
    .map(bl => ({
      start: toLocalDateStr(bl.startAt, companyTimezone),
      end:   toLocalDateStr(bl.endAt, companyTimezone),
      closed: !!bl.closed,
    }))
  // Closed season only (no other block that day): grey stripes and "Closed".
  const isClosedOnly = (d: string) => {
    const hits = blockedRanges.filter(r => d >= r.start && d < r.end)
    return hits.length > 0 && hits.every(r => r.closed)
  }

  const isBooked  = (d: string) => bookedRanges.some(r => d >= r.start && (d < r.end || (!sameDayChangeover && d === r.end)))
  const isBlocked = (d: string) => blockedRanges.some(r => d >= r.start && d < r.end)

  const activeRange = rangeSelection?.vehicleId === vehicle.id ? rangeSelection : undefined
  const pickupStr   = activeRange?.pickupDate
  const returnStr   = activeRange?.returnDate
  const awaitingReturn = pickupStr !== undefined && returnStr === undefined
  // Same-day changeover: the first day of the next booking can be the guest's return day.
  const returnOk = (d: string) => sameDayChangeover && pickupStr !== undefined && d > pickupStr
    && bookedRanges.some(r => r.start === d) && !bookedRanges.some(r => d > r.start && d < r.end) && !isBlocked(d)
  const extendDay = activeRange?.canExtend && returnStr
    ? new Date(Date.parse(`${returnStr}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10) : undefined

  // 3 rolling months starting from current month in company timezone
  const nowParts = new Date().toLocaleDateString('en-CA', {
    timeZone: companyTimezone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).split('-').map(Number)
  const [curYear, curMonth] = nowParts

  // Booking window (176): this month up to `bookingMonths` ahead; 3 months shown at a time (1 when narrow).
  const SHOWN = narrow ? 1 : 3
  const maxOffset = Math.max(0, bookingMonths - (SHOWN - 1))
  const monthAt = (i: number) => {
    let y = curYear, m = curMonth + i
    while (m > 12) { m -= 12; y++ }
    return { year: y, month: m }
  }
  // Open on the first month with a free day (not booked or closed), within the window.
  const firstFree = (() => {
    const start = Date.parse(`${todayStr}T00:00:00Z`)
    for (let i = 0; i <= bookingMonths * 31; i++) {
      const d = new Date(start + i * 86_400_000).toISOString().slice(0, 10)
      if (!isBooked(d) && !isBlocked(d)) {
        const [y, m] = d.split('-').map(Number)
        return Math.min(maxOffset, (y - curYear) * 12 + (m - curMonth))
      }
    }
    return 0
  })()
  const shownFrom = Math.min(maxOffset, Math.max(0, offset ?? firstFree))
  // Dates typed in the form (or picked elsewhere) outside the shown months: show their month.
  if (pickupStr !== seenPickup) {
    setSeenPickup(pickupStr)
    if (pickupStr) {
      const [py, pm] = pickupStr.split('-').map(Number)
      const idx = (py - curYear) * 12 + (pm - curMonth)
      if (idx < shownFrom || idx >= shownFrom + SHOWN) setOffset(Math.min(maxOffset, Math.max(0, idx)))
    }
  }
  const months: { year: number; month: number }[] = []
  for (let i = 0; i < SHOWN; i++) months.push(monthAt(shownFrom + i))

  function handleClick(dateStr: string) {
    if (!onDayClick) return
    if (dateStr < todayStr) return
    if ((isBooked(dateStr) || isBlocked(dateStr)) && !returnOk(dateStr)) return
    if (awaitingReturn && dateStr < pickupStr!) return // the pickup day itself: unselects it
    onDayClick(vehicle.id, dateStr)
  }

  return (
    <div ref={rootRef} data-testid="widget-calendar" data-shown={SHOWN}>
      {/* Kevin 2026-12-26: the arrows never move. ‹ › sit at the two ends of the bar, "× Clear dates"
          in the middle; every button is a 44 px tap target (the pill is what shows), so the bar is
          the same height with or without the chip. The bar comes before the "now tap the return day"
          note, so that note can't push it down either. */}
      {(maxOffset > 0 || onClear) && (
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12, gap: 8 }}>
          {maxOffset > 0 ? <button type="button" data-testid="widget-month-prev" disabled={shownFrom <= 0} onClick={() => setOffset(Math.max(0, shownFrom - 1))}
            aria-label={t('calendar.prev')}
            style={{ minHeight: 44, padding: '6px 12px', fontSize: 14, border: '1px solid rgb(var(--wt-border))', borderRadius: 6, background: '#fff',
              cursor: shownFrom <= 0 ? 'default' : 'pointer', opacity: shownFrom <= 0 ? 0.4 : 1, fontFamily: 'inherit' }}>‹ {t('calendar.prev')}</button> : <span />}
          {onClear && (
            <button type="button" data-testid="widget-clear-dates" onClick={onClear}
              style={{ minHeight: 44, minWidth: 0, display: 'inline-flex', alignItems: 'center', padding: 0, border: 0, background: 'none', cursor: 'pointer', fontFamily: 'inherit' }}>
              <span style={{ padding: '4px 10px', fontSize: 13, fontWeight: 500, border: '1px solid rgb(var(--wt-border))', borderRadius: 999,
                background: '#fff', color: 'rgb(var(--wt-text))', whiteSpace: 'nowrap' }}>
                <span aria-hidden="true">× </span>{t('clearDates')}
              </span>
            </button>
          )}
          {maxOffset > 0 ? <button type="button" data-testid="widget-month-next" disabled={shownFrom >= maxOffset} onClick={() => setOffset(Math.min(maxOffset, shownFrom + 1))}
            aria-label={t('calendar.next')}
            style={{ minHeight: 44, padding: '6px 12px', fontSize: 14, border: '1px solid rgb(var(--wt-border))', borderRadius: 6, background: '#fff',
              cursor: shownFrom >= maxOffset ? 'default' : 'pointer', opacity: shownFrom >= maxOffset ? 0.4 : 1, fontFamily: 'inherit' }}>{t('calendar.next')} ›</button> : <span />}
        </div>
      )}
      {awaitingReturn && (
        <div style={{
          marginBottom: 14,
          fontSize: 13,
          color: 'rgb(var(--wt-brand-text))',
          fontWeight: 500,
          padding: '8px 14px',
          background: 'rgb(var(--wt-brand) / 0.07)',
          borderRadius: 6,
          borderLeft: '3px solid rgb(var(--wt-brand) / 0.55)',
        }}>
          {t('calendar.pickupSelected')}
        </div>
      )}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 28 }} onMouseLeave={onDayHover ? () => onDayHover(vehicle.id, null) : undefined} data-testid="widget-months" data-from={`${months[0].year}-${String(months[0].month).padStart(2, '0')}`}>
        {months.map(({ year, month }) => {
          const grid = buildMonthGrid(year, month, companyTimezone)
          return (
            // One month (narrow): centred once it stops growing (wider phones), same size rules.
            <div key={`${year}-${month}`} style={{ flex: '1 1 220px', minWidth: 220, maxWidth: 340, marginInline: narrow ? 'auto' : undefined }}>

              {/* Month title */}
              <div style={{
                textAlign: 'center',
                fontSize: 14,
                fontWeight: 700,
                color: 'rgb(var(--wt-text))',
                marginBottom: 10,
                paddingBottom: 8,
                borderBottom: '1.5px solid rgb(var(--wt-brand) / 0.25)',
              }}>
                {new Intl.DateTimeFormat(locale, { month: 'long' }).format(new Date(year, month - 1))} {year}
              </div>

              {/* Weekday labels */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', marginBottom: 4 }}>
                {weekdays.map(d => (
                  <div key={d} style={{
                    textAlign: 'center',
                    fontSize: 10,
                    fontWeight: 600,
                    color: 'rgb(var(--wt-muted))',
                    paddingBottom: 4,
                    userSelect: 'none',
                  }}>
                    {d}
                  </div>
                ))}
              </div>

              {/* Day grid */}
              {grid.map((week, wi) => (
                <div key={wi} style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, marginBottom: 2 }}>
                  {week.map((dateStr, di) => {
                    if (!dateStr) return <div key={di} />

                    const isPast   = dateStr < todayStr
                    const booked   = isBooked(dateStr)
                    const blocked  = isBlocked(dateStr)
                    const isToday  = dateStr === todayStr
                    const isPickup = dateStr === pickupStr
                    const isReturn = dateStr === returnStr
                    const inRange  = !!(pickupStr && returnStr && dateStr > pickupStr && dateStr < returnStr)
                    const lastChosen = returnStr ?? pickupStr
                    const inPreview = !!(previewTo && lastChosen && dateStr > lastChosen && dateStr <= previewTo)
                    const isWeekend = di === 5 || di === 6

                    let cellBg      = isWeekend ? 'rgb(var(--wt-muted) / 0.05)' : 'transparent'
                    let cellColor   = 'rgb(var(--wt-text))'
                    let cellBorder  = '1.5px solid transparent'
                    let cellCursor  = 'default'
                    let cellFw: number | undefined = undefined

                    if (isPickup || isReturn) {
                      // The guest's own dates: green (dark slate if the brand is green), never "Booked"'s colour.
                      cellBg     = 'rgb(var(--wt-select, 21 128 61))'
                      cellColor  = '#fff'
                      cellFw     = 700
                      cellCursor = 'default'
                    } else if (inRange) {
                      cellBg     = 'rgb(var(--wt-select, 21 128 61) / 0.10)'
                      cellBorder = '1.5px solid rgb(var(--wt-select, 21 128 61) / 0.35)'
                    } else if (inPreview) {
                      cellBg     = 'rgb(var(--wt-select, 21 128 61) / 0.06)'
                      cellBorder = '1.5px dashed rgb(var(--wt-select, 21 128 61) / 0.45)'
                      cellCursor = 'pointer'
                    } else if (booked) {
                      cellBg     = 'rgb(var(--wt-brand))'
                      cellColor  = 'rgb(var(--wt-on-brand, 255 255 255))'
                      cellBorder = '1.5px solid rgb(var(--wt-brand) / 0.90)'
                      cellCursor = returnOk(dateStr) ? 'pointer' : 'not-allowed'
                    } else if (blocked && isClosedOnly(dateStr)) {
                      cellBg     = CLOSED_BG
                      cellBorder = '1.5px dashed rgb(var(--wt-muted) / 0.55)'
                      cellColor  = 'rgb(var(--wt-muted))'
                      cellCursor = 'not-allowed'
                    } else if (blocked) {
                      cellBg     = 'rgb(220 38 38 / 0.18)'
                      cellBorder = '1.5px solid rgb(220 38 38 / 0.50)'
                      cellColor  = 'rgb(var(--wt-muted))'
                      cellCursor = 'not-allowed'
                    } else if (isPast) {
                      // Readable grey (WCAG), still clearly not choosable.
                      cellColor  = 'rgb(var(--wt-muted))'
                      cellBg     = 'transparent'
                    } else if (isToday) {
                      cellBorder = '2px solid rgb(var(--wt-brand) / 0.70)'
                      cellColor  = 'rgb(var(--wt-brand-text, var(--wt-brand)))'
                      cellFw     = 700
                      cellCursor = 'pointer'
                    } else {
                      cellCursor = 'pointer'
                    }

                    return (
                      <div
                        key={dateStr}
                        onClick={() => handleClick(dateStr)}
                        onMouseEnter={onDayHover && !isPast && ((!booked && !blocked) || returnOk(dateStr)) ? () => onDayHover(vehicle.id, dateStr) : undefined}
                        data-testid="widget-day"
                        data-date={dateStr}
                        data-return-ok={returnOk(dateStr) ? 'true' : undefined}
                        data-selected={isPickup ? 'pickup' : isReturn ? 'return' : inRange ? 'range' : inPreview ? 'preview' : undefined}
                        data-state={booked ? 'booked' : blocked ? (isClosedOnly(dateStr) ? 'closed' : 'unavailable') : isPast ? 'past' : 'free'}
                        title={booked ? t('legend.booked') : blocked ? (isClosedOnly(dateStr) ? t('legend.closed') : t('legend.unavailable')) : undefined}
                        style={{
                          aspectRatio: '1',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 13,
                          fontWeight: cellFw,
                          color: cellColor,
                          background: cellBg,
                          border: cellBorder,
                          borderRadius: 6,
                          cursor: cellCursor,
                          userSelect: 'none',
                          position: 'relative',
                        }}
                      >
                        {parseInt(dateStr.split('-')[2], 10)}
                        {dateStr === extendDay && (
                          <span data-testid="widget-extend-arrow" aria-hidden="true" className="wt-nudge"
                            style={{ position: 'absolute', left: 1, top: '50%', fontSize: 12, fontWeight: 800, lineHeight: 1, color: 'rgb(var(--wt-select, 21 128 61))', pointerEvents: 'none' }}>→</span>
                        )}
                      </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
