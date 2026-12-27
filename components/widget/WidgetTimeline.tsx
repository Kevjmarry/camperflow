'use client'

import { useRef, useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { sharedSpans } from '@/lib/booking/closedDays'
import { useTranslations, useLocale } from 'next-intl'

export interface WidgetVehicle {
  id: string
  name: string
}

export interface WidgetBookingSlot {
  vehicleId: string
  pickupAt: string
  returnAt: string
}

export interface WidgetBlockSlot {
  vehicleId: string
  startAt: string
  endAt: string
  /** Closed season (Kevin 2026-12-25): grey stripes and "Closed", not red "Unavailable". */
  closed?: boolean
}

interface RangeSelection {
  vehicleId: string
  pickupDate: string
  returnDate?: string
  /** At the shortest stay with the next day free: a green arrow invites a longer trip. */
  canExtend?: boolean
}

interface Props {
  vehicles: WidgetVehicle[]
  bookings: WidgetBookingSlot[]
  vehicleBlocks: WidgetBlockSlot[]
  companyTimezone?: string
  onDayClick?: (vehicleId: string, dateStr: string) => void
  rangeSelection?: RangeSelection
  /** Days shown after today: the company's booking window (176). Default 90. */
  daysForward?: number
  /** Scroll to this date first (the first bookable day), instead of today. */
  scrollToDate?: string
  /** Mouse preview (Kevin 2026-12-23): a light bar after the chosen days up to this day. */
  previewTo?: string
  onDayHover?: (vehicleId: string, dateStr: string | null) => void
  /** Set while days are chosen: the "× Clear dates" chip next to the week arrows. */
  onClear?: () => void
  /** A link on the right of the top bar, e.g. "Buy a gift voucher" (Kevin 2026-12-26). */
  headerLink?: ReactNode
}

const DAYS_BACK = 7
// Kevin 2026-12-26: a computer shows the whole month (day width fits the space, 26–48 px); narrower
// screens (tablet) keep 32 px days, about 2 weeks in view, and the arrows move half a month.
const SCROLL_PX_PER_DAY = 32
const MIN_FIT_PX = 26
const MAX_FIT_PX = 48
const FIT_DAYS = 31
const HALF_MONTH_DAYS = 14
const LEFT_COL_PX = 164
const ROW_H = 42

/** Day width and mode for a scroll area this wide. */
function dayWidthFor(containerPx: number): { px: number; fit: 'month' | 'scroll' } {
  const px = Math.min(MAX_FIT_PX, Math.floor((containerPx - LEFT_COL_PX) / FIT_DAYS))
  return px >= MIN_FIT_PX ? { px, fit: 'month' } : { px: SCROLL_PX_PER_DAY, fit: 'scroll' }
}
const reducedMotion = () => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

// Bars: brand color for booked, muted red for vehicle blocks
const BOOKED_BG = 'rgb(var(--wt-brand) / 0.65)'
const BOOKED_BORDER = 'rgb(var(--wt-brand) / 0.90)'
const BLOCK_BG = 'rgb(220 38 38 / 0.20)'
const BLOCK_BORDER = 'rgb(220 38 38 / 0.55)'
export const CLOSED_BG = 'repeating-linear-gradient(135deg, rgb(var(--wt-muted) / 0.18) 0 6px, rgb(var(--wt-muted) / 0.06) 6px 12px)'
export const CLOSED_BORDER = '1px dashed rgb(var(--wt-muted) / 0.55)'

export default function WidgetTimeline({ vehicles, bookings, vehicleBlocks, companyTimezone = 'UTC', onDayClick, rangeSelection, daysForward = 90, scrollToDate, previewTo, onDayHover, onClear, headerLink }: Props) {
  const t = useTranslations('widget')
  const locale = useLocale()
  const scrollRef = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)
  // Day width follows the scroll area's width (ResizeObserver below).
  const [{ px: PX_PER_DAY, fit }, setDayWidth] = useState<{ px: number; fit: 'month' | 'scroll' }>({ px: SCROLL_PX_PER_DAY, fit: 'scroll' })
  const pxRef = useRef(SCROLL_PX_PER_DAY)
  // The day at the left edge, so a new day width keeps the same days in view.
  const anchorDay = useRef(DAYS_BACK)
  const TOTAL_DAYS = DAYS_BACK + daysForward
  const TIMELINE_PX = TOTAL_DAYS * PX_PER_DAY
  const DAY_BG = `repeating-linear-gradient(to right, rgb(var(--wt-muted) / 0.03) 0, rgb(var(--wt-muted) / 0.03) ${PX_PER_DAY}px, transparent ${PX_PER_DAY}px, transparent ${PX_PER_DAY * 2}px)`
  const TODAY_L = DAYS_BACK * PX_PER_DAY
  // First day visible to the right of the van names: its month and year stay shown in the corner.
  const [firstVisible, setFirstVisible] = useState(DAYS_BACK)
  const [, setVisibleDays] = useState(21)
  // Where the scroll is, for the ‹ › week buttons (off at either end).
  const [atStart, setAtStart] = useState(false)
  const [atEnd, setAtEnd] = useState(false)
  const readScroll = (el: HTMLDivElement) => {
    const px = pxRef.current
    anchorDay.current = Math.round(el.scrollLeft / px)
    setFirstVisible(anchorDay.current)
    setVisibleDays(Math.max(1, Math.floor((el.clientWidth - LEFT_COL_PX) / px)))
    setAtStart(el.scrollLeft <= 1)
    setAtEnd(el.scrollLeft >= el.scrollWidth - el.clientWidth - 1)
  }

  useEffect(() => { setMounted(true) }, [])

  // Measure the scroll area: on mount and whenever it changes size.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!mounted || !el) return
    const measure = () => {
      const next = dayWidthFor(el.clientWidth)
      setDayWidth((cur) => (cur.px === next.px && cur.fit === next.fit ? cur : next))
      readScroll(el)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted])

  // A new day width: keep the same first day at the left edge.
  useLayoutEffect(() => {
    if (pxRef.current === PX_PER_DAY) return
    pxRef.current = PX_PER_DAY
    const el = scrollRef.current
    if (!el) return
    el.scrollLeft = anchorDay.current * PX_PER_DAY
    readScroll(el)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [PX_PER_DAY])

  useEffect(() => {
    if (mounted && scrollRef.current) {
      // Open on the first bookable day (176), else today.
      const todayStr = new Date().toLocaleDateString('en-CA', { timeZone: companyTimezone })
      const goal = scrollToDate && scrollToDate > todayStr ? scrollToDate : todayStr
      const target = Math.round((Date.parse(`${goal}T00:00:00Z`) - Date.parse(`${todayStr}T00:00:00Z`)) / 86_400_000)
      // Kevin 2026-12-25, month by month: the view starts on the 1st of that day's month.
      const dayOfMonth = Number(goal.slice(8, 10))
      scrollRef.current.scrollLeft = Math.max(0, DAYS_BACK + target - (dayOfMonth - 1)) * pxRef.current
      readScroll(scrollRef.current)
    }
  }, [mounted, scrollToDate, companyTimezone])

  if (!mounted) return null

  const now = new Date()

  // Compute company-local today midnight (same pattern as OperationsBookingTimeline)
  const tzParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: companyTimezone,
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(now)
  const tzH = +(tzParts.find(p => p.type === 'hour')!.value)
  const tzM = +(tzParts.find(p => p.type === 'minute')!.value)
  const tzS = +(tzParts.find(p => p.type === 'second')!.value)
  const todayMidnight = new Date(now.getTime() - (tzH * 3600 + tzM * 60 + tzS) * 1000 - now.getMilliseconds())

  const windowStart = new Date(todayMidnight.getTime() - DAYS_BACK * 86_400_000)

  function dayOffset(date: Date): number {
    return (date.getTime() - windowStart.getTime()) / 86_400_000
  }

  // Find the day-index for a YYYY-MM-DD string (company-timezone local date)
  function findDayIndex(dateStr: string): number {
    for (let d = 0; d < TOTAL_DAYS; d++) {
      if (new Date(windowStart.getTime() + d * 86_400_000)
          .toLocaleDateString('en-CA', { timeZone: companyTimezone }) === dateStr) {
        return d
      }
    }
    return -1
  }

  // Month markers
  const monthMarkers: { label: string; leftPct: number }[] = []
  const monthStartDays: number[] = []
  {
    const wsParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: companyTimezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(windowStart)
    let mYear  = +(wsParts.find(p => p.type === 'year')!.value)
    let mMonth = +(wsParts.find(p => p.type === 'month')!.value)
    const mDay = +(wsParts.find(p => p.type === 'day')!.value)
    if (mDay > 1) { if (++mMonth > 12) { mMonth = 1; mYear++ } }
    while (true) {
      const noon = Date.UTC(mYear, mMonth - 1, 1, 12, 0, 0, 0)
      const np = new Intl.DateTimeFormat('en-GB', {
        timeZone: companyTimezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      }).formatToParts(new Date(noon))
      const nh = +(np.find(p => p.type === 'hour')!.value)
      const nm = +(np.find(p => p.type === 'minute')!.value)
      const ns = +(np.find(p => p.type === 'second')!.value)
      const firstMs = noon - (nh * 3600 + nm * 60 + ns) * 1000
      const off = (firstMs - windowStart.getTime()) / 86_400_000
      if (off >= TOTAL_DAYS) break
      if (off >= 0) {
        monthStartDays.push(Math.round(off))
        monthMarkers.push({
          // Month name and full year ("Mar 2027"), never "Mar 27" (read as 27 March, Cowork 2026-12-23).
          label: new Date(firstMs).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: companyTimezone }),
          leftPct: (off / TOTAL_DAYS) * 100,
        })
      }
      if (++mMonth > 12) { mMonth = 1; mYear++ }
    }
  }

  // Day markers
  const dayMarkers: { label: string; leftPx: number; isToday: boolean; day: number }[] = []
  const weekendOffsets: number[] = []
  const weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: companyTimezone, weekday: 'short' })
  for (let d = 0; d < TOTAL_DAYS; d++) {
    const date = new Date(windowStart.getTime() + d * 86_400_000)
    const dayNum = date.toLocaleDateString('en-CA', { timeZone: companyTimezone, day: 'numeric' })
    dayMarkers.push({ label: dayNum, leftPx: (d + 0.5) * PX_PER_DAY, isToday: d === DAYS_BACK, day: d })
    if (weekdayFmt.format(date) === 'Sun') weekendOffsets.push(d * PX_PER_DAY)
  }

  // Group by vehicle
  const bookingsByVehicle = new Map<string, WidgetBookingSlot[]>()
  for (const b of bookings) {
    if (!bookingsByVehicle.has(b.vehicleId)) bookingsByVehicle.set(b.vehicleId, [])
    bookingsByVehicle.get(b.vehicleId)!.push(b)
  }
  const blocksByVehicle = new Map<string, WidgetBlockSlot[]>()
  for (const bl of vehicleBlocks) {
    if (!blocksByVehicle.has(bl.vehicleId)) blocksByVehicle.set(bl.vehicleId, [])
    blocksByVehicle.get(bl.vehicleId)!.push(bl)
  }

  // Closed for every van at once (closed season): one grey "Closed" band across all rows (Kevin 2026-12-25).
  const companyClosed = vehicles.length >= 2
    ? sharedSpans(vehicles.map((v) => (blocksByVehicle.get(v.id) ?? []).filter((bl) => bl.closed)
        .map((bl) => [new Date(bl.startAt).getTime(), new Date(bl.endAt).getTime()] as [number, number])))
    : []
  const inCompanyClosed = (bl: WidgetBlockSlot) => !!bl.closed && companyClosed.some(([a, b]) =>
    a <= new Date(bl.startAt).getTime() && b >= new Date(bl.endAt).getTime())

  // True when we're waiting for the user to click a return date on the pending vehicle
  const awaitingReturn = rangeSelection !== undefined && rangeSelection.returnDate === undefined

  // The chosen days, pickup and return both included: the guest has the van on both days.
  const selStart = rangeSelection ? findDayIndex(rangeSelection.pickupDate) : -1
  const selEnd = rangeSelection?.returnDate ? findDayIndex(rangeSelection.returnDate) : selStart
  const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  // Kevin 2026-12-25, month by month: the header names the month the view starts in (‹ › go to the
  // 1st of the previous / next month). The days of the next month after it sit past a dividing line.
  const visibleMonth = new Date(windowStart.getTime() + (Math.min(TOTAL_DAYS - 1, Math.max(0, firstVisible)) + 0.5) * 86_400_000)
    .toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: companyTimezone })
  const scrollMonth = (dir: 1 | -1) => {
    const el = scrollRef.current
    if (!el) return
    const cur = Math.round(el.scrollLeft / PX_PER_DAY)
    // Whole month in view: to the 1st of the next / previous month. About 2 weeks in view: half a month.
    const target = fit === 'scroll'
      ? Math.min(TOTAL_DAYS, Math.max(0, cur + dir * HALF_MONTH_DAYS))
      : dir > 0
        ? (monthStartDays.find((d) => d > cur) ?? TOTAL_DAYS)
        : ([...monthStartDays].reverse().find((d) => d < cur) ?? 0)
    el.scrollTo({ left: target * PX_PER_DAY, behavior: reducedMotion() ? 'auto' : 'smooth' })
  }
  const showFades = fit === 'scroll'

  return (
    // One white surface for the whole timeline, header included: on a tinted host page the sticky
    // corner above the van names no longer shows up as a lone white box (Epic, 2026-12-13).
    <div style={{ width: '100%', minWidth: 0, background: 'rgb(var(--wt-surface))', borderRadius: 8 }}>
      {/* Kevin 2026-12-22: bigger month in the middle with ‹ › week buttons, a thicker scrollbar
          (mouse users on a PC), bigger day numbers. Touch scrolling is unchanged. */}
      <style>{`
        .wt-nav { width: 36px; height: 36px; flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center;
          border: 1px solid rgb(var(--wt-muted) / 0.35); border-radius: 8px; background: rgb(var(--wt-surface));
          color: rgb(var(--wt-text)); font-size: 22px; line-height: 1; cursor: pointer; padding: 0; }
        .wt-nav:hover:not(:disabled), .wt-nav:focus-visible { color: rgb(var(--wt-brand)); border-color: rgb(var(--wt-brand)); }
        .wt-nav:disabled { opacity: 0.35; cursor: default; }
        /* "× Clear dates": the button is the tap area, the pill inside is what shows. */
        .wt-clear { min-height: 36px; display: inline-flex; align-items: center; padding: 0; border: 0; background: none;
          cursor: pointer; font-family: inherit; }
        /* Touch screens: 44 px tap targets (the row height stays the same with or without the chip). */
        @media (pointer: coarse) {
          .wt-nav { width: 44px; height: 44px; }
          .wt-clear { min-height: 44px; }
        }
        .wt-fade { transition: opacity 0.2s ease; }
        @media (prefers-reduced-motion: reduce) { .wt-fade { transition: none; } }
        /* Chrome/Edge ignore the ::-webkit-scrollbar rules when scrollbar-color is set (thin pale bar,
           Cowork 2026-12-23), so the standard properties are only for browsers without them (Firefox). */
        @supports not selector(::-webkit-scrollbar) {
          .wt-scroll { scrollbar-width: auto; scrollbar-color: rgb(var(--wt-muted) / 0.75) rgb(var(--wt-muted) / 0.10); }
        }
        .wt-scroll::-webkit-scrollbar { height: 14px; }
        .wt-scroll::-webkit-scrollbar-track { background: rgb(var(--wt-muted) / 0.12); border-radius: 7px; }
        .wt-scroll::-webkit-scrollbar-thumb { background: rgb(var(--wt-muted) / 0.75); border-radius: 7px; border: 2px solid transparent; background-clip: padding-box; min-width: 60px; }
        .wt-scroll::-webkit-scrollbar-thumb:hover { background: rgb(var(--wt-brand)); }
      `}</style>
      {/* Kevin 2026-12-26: the arrows never move. Three columns: the arrows and month sit in the
          middle one (the month a fixed width), "× Clear dates" has its own spot on the right. */}
      <div data-testid="timeline-nav" style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) auto minmax(0, 1fr)', alignItems: 'center', columnGap: 12, padding: '6px 4px' }}>
        <span aria-hidden="true" />
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
          <button type="button" className="wt-nav" data-testid="timeline-prev" aria-label={t('timelinePrevMonth')} title={t('timelinePrevMonth')}
            disabled={atStart} onClick={() => scrollMonth(-1)}>‹</button>
          <span data-testid="timeline-month" aria-live="polite" style={{ fontSize: 16, fontWeight: 700, color: 'rgb(var(--wt-text))', whiteSpace: 'nowrap',
            textTransform: 'capitalize', width: '11em', textAlign: 'center', flex: '0 1 auto', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {visibleMonth}
          </span>
          <button type="button" className="wt-nav" data-testid="timeline-next" aria-label={t('timelineNextMonth')} title={t('timelineNextMonth')}
            disabled={atEnd} onClick={() => scrollMonth(1)}>›</button>
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 4, minWidth: 0 }}>
          {headerLink}
          {onClear && (
            <button type="button" className="wt-clear" data-testid="widget-clear-dates" onClick={onClear}>
              <span style={{ padding: '4px 10px', fontSize: 13, fontWeight: 500, border: '1px solid rgb(var(--wt-border))', borderRadius: 999,
                background: '#fff', color: 'rgb(var(--wt-text))', whiteSpace: 'nowrap' }}>
                <span aria-hidden="true">× </span>{t('clearDates')}
              </span>
            </button>
          )}
        </div>
      </div>
    <div style={{ position: 'relative' }}>
    {/* About 2 weeks in view (tablet): a soft fade says there is more to either side. */}
    <div data-testid="timeline-fade-left" data-shown={showFades && !atStart ? 'true' : 'false'} aria-hidden="true" className="wt-fade"
      style={{ position: 'absolute', top: 0, bottom: 0, left: LEFT_COL_PX, width: 28, zIndex: 5, pointerEvents: 'none',
        background: 'linear-gradient(to right, rgb(var(--wt-surface)), rgb(var(--wt-surface) / 0))', opacity: showFades && !atStart ? 1 : 0 }} />
    <div data-testid="timeline-fade-right" data-shown={showFades && !atEnd ? 'true' : 'false'} aria-hidden="true" className="wt-fade"
      style={{ position: 'absolute', top: 0, bottom: 0, right: 0, width: 36, zIndex: 5, pointerEvents: 'none', borderRadius: '0 8px 8px 0',
        background: 'linear-gradient(to left, rgb(var(--wt-surface)), rgb(var(--wt-surface) / 0))', opacity: showFades && !atEnd ? 1 : 0 }} />
    <div data-testid="widget-timeline" data-day-px={PX_PER_DAY} data-fit={fit} className="wt-scroll" tabIndex={0} role="region" aria-label={t('timelineScrollLabel')} style={{ overflowX: 'auto', width: '100%', overscrollBehaviorX: 'contain', background: 'rgb(var(--wt-surface))', borderRadius: 8 }} ref={scrollRef}
      onScroll={(e) => readScroll(e.currentTarget)}>
      <div style={{ minWidth: `${LEFT_COL_PX + TIMELINE_PX}px` }}>

        {/* Month markers row (the month in view is in the header above). */}
        <div style={{ display: 'flex' }}>
          <div style={{ width: LEFT_COL_PX, flexShrink: 0, position: 'sticky', left: 0, zIndex: 4, background: 'rgb(var(--wt-surface))' }} />
          <div style={{ flex: 1, position: 'relative', height: 16 }}>
            {monthMarkers.map(({ label, leftPct }) => (
              <div
                key={label}
                data-testid="timeline-month-marker"
                style={{
                  position: 'absolute',
                  left: `${leftPct}%`,
                  fontSize: 12,
                  fontWeight: 600,
                  color: 'rgb(var(--wt-muted))',
                  whiteSpace: 'nowrap',
                  userSelect: 'none',
                  textTransform: 'capitalize',
                }}
              >
                {label}
              </div>
            ))}
          </div>
        </div>

        {/* Day numbers row */}
        <div style={{ display: 'flex', marginBottom: 2 }}>
          <div style={{ width: LEFT_COL_PX, flexShrink: 0, position: 'sticky', left: 0, zIndex: 4, background: 'rgb(var(--wt-surface))' }} />
          <div style={{ flex: 1, position: 'relative', height: 22 }}>
            {dayMarkers.map(({ label, leftPx, isToday, day }) => {
              const chosen = selStart >= 0 && (day === selStart || day === selEnd)
              return (
              <div
                key={leftPx}
                data-testid={chosen ? 'timeline-day-chosen' : isToday ? 'timeline-day-today' : 'timeline-day-number'}
                style={{
                  position: 'absolute',
                  left: leftPx,
                  transform: 'translateX(-50%)',
                  fontSize: isToday || chosen ? 16 : 14,
                  lineHeight: '22px',
                  fontWeight: isToday || chosen ? 700 : undefined,
                  color: chosen ? 'rgb(var(--wt-select, 21 128 61))' : isToday ? 'rgb(var(--wt-brand-text, var(--wt-brand)))' : 'rgb(var(--wt-muted))',
                  userSelect: 'none',
                }}
              >
                {label}
              </div>
              )
            })}
          </div>
        </div>

        {/* Vehicle rows */}
        <div style={{ display: 'flex' }}>

          {/* Sticky vehicle name column */}
          <div style={{ width: LEFT_COL_PX, flexShrink: 0, position: 'sticky', left: 0, zIndex: 3, background: 'rgb(var(--wt-surface))' }}>
            {vehicles.map((v, i) => (
              <div
                key={v.id}
                style={{
                  height: ROW_H,
                  display: 'flex',
                  alignItems: 'center',
                  borderTop: '1px solid rgb(var(--wt-border) / 0.7)',
                  background: i % 2 !== 0 ? 'rgb(var(--wt-muted) / 0.04)' : 'transparent',
                }}
              >
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 500,
                    color: 'rgb(var(--wt-text))',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    paddingLeft: 4,
                    paddingRight: 10,
                    maxWidth: '100%',
                  }}
                >
                  {v.name}
                </span>
              </div>
            ))}
            <div style={{ borderTop: '1px solid rgb(var(--wt-border) / 0.7)' }} />
          </div>

          {/* Bar area */}
          <div style={{ flex: 1, position: 'relative', zIndex: 0 }}>

            {companyClosed.map(([a, b]) => {
              const cStart = Math.max(0, dayOffset(new Date(a)))
              const cEnd = Math.min(TOTAL_DAYS, dayOffset(new Date(b)))
              if (cStart >= cEnd) return null
              return (
                <div key={`cc-${a}`} data-testid="timeline-company-closed" title={t('legend.closed')}
                  style={{ position: 'absolute', top: 0, bottom: 0, left: cStart * PX_PER_DAY, width: (cEnd - cStart) * PX_PER_DAY,
                    background: CLOSED_BG, borderLeft: CLOSED_BORDER, borderRight: CLOSED_BORDER, zIndex: 1, pointerEvents: 'none', overflow: 'hidden' }}>
                  <span style={{ position: 'sticky', left: 4, display: 'inline-block', marginTop: 4, padding: '0 6px', fontSize: 11, fontWeight: 600,
                    color: 'rgb(var(--wt-text))', background: 'rgb(var(--wt-surface) / 0.85)', borderRadius: 4, whiteSpace: 'nowrap' }}>{t('legend.closed')}</span>
                </div>
              )
            })}

            {/* A clear line where each month starts. */}
            {monthStartDays.map((d) => (
              <div key={`ml-${d}`} data-testid="timeline-month-line" style={{ position: 'absolute', top: 0, bottom: 0, left: d * PX_PER_DAY - 1, width: 2, background: 'rgb(var(--wt-muted) / 0.45)', pointerEvents: 'none', zIndex: 2 }} />
            ))}

            {/* Today highlight */}
            <div style={{ position: 'absolute', top: 0, bottom: 0, left: TODAY_L, width: PX_PER_DAY, background: 'rgb(var(--wt-brand) / 0.18)', pointerEvents: 'none', zIndex: 0 }} />

            {vehicles.map((v, i) => {
              const vBookings = bookingsByVehicle.get(v.id) ?? []
              const vBlocks = blocksByVehicle.get(v.id) ?? []
              const vBlocksShown = vBlocks.filter((bl) => !inCompanyClosed(bl)) // closed season: drawn once as the band

              // Cursor: crosshair on the active vehicle while awaiting return date
              const rowCursor = onDayClick
                ? (awaitingReturn && rangeSelection!.vehicleId === v.id ? 'crosshair' : 'pointer')
                : undefined

              return (
                <div
                  key={v.id}
                  onClick={onDayClick ? (e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    const d = Math.floor((e.clientX - rect.left) / PX_PER_DAY)
                    if (d < DAYS_BACK || d >= TOTAL_DAYS) return
                    const isOccupied =
                      vBookings.some(b => {
                        const s = dayOffset(new Date(b.pickupAt))
                        const en = dayOffset(new Date(b.returnAt))
                        return s < d + 1 && en > d
                      }) ||
                      vBlocks.some(bl => {
                        const s = dayOffset(new Date(bl.startAt))
                        const en = dayOffset(new Date(bl.endAt))
                        return s < d + 1 && en > d
                      })
                    if (isOccupied) return
                    const dateStr = new Date(windowStart.getTime() + d * 86_400_000)
                      .toLocaleDateString('en-CA', { timeZone: companyTimezone })
                    onDayClick(v.id, dateStr)
                  } : undefined}
                  onMouseMove={onDayHover ? (e) => {
                    const rect = e.currentTarget.getBoundingClientRect()
                    const d = Math.floor((e.clientX - rect.left) / PX_PER_DAY)
                    if (d < DAYS_BACK || d >= TOTAL_DAYS) return
                    onDayHover(v.id, new Date(windowStart.getTime() + d * 86_400_000).toLocaleDateString('en-CA', { timeZone: companyTimezone }))
                  } : undefined}
                  onMouseLeave={onDayHover ? () => onDayHover(v.id, null) : undefined}
                  style={{
                    height: ROW_H,
                    position: 'relative',
                    borderTop: '1px solid rgb(var(--wt-border) / 0.7)',
                    background: i % 2 !== 0 ? `${DAY_BG}, rgb(var(--wt-muted) / 0.04)` : DAY_BG,
                    cursor: rowCursor,
                  }}
                >
                  {weekendOffsets.map(leftPx => (
                    <div key={leftPx} style={{ position: 'absolute', top: 0, bottom: 0, left: leftPx, width: PX_PER_DAY, background: '#f3f0ff', pointerEvents: 'none', zIndex: 0 }} />
                  ))}

                  {/* Range selection: a solid bar like the "Your dates" legend, pickup and return day
                      included, with the dates written in it when there is room (Epic, 2026-12-21). */}
                  {(() => {
                    if (!rangeSelection || rangeSelection.vehicleId !== v.id) return null
                    const startD = findDayIndex(rangeSelection.pickupDate)
                    if (startD < 0) return null
                    const endD = rangeSelection.returnDate
                      ? findDayIndex(rangeSelection.returnDate) + 1
                      : startD + 1
                    if (rangeSelection.returnDate && endD < 1) return null
                    const cStart = Math.max(0, startD)
                    const cEnd = Math.min(TOTAL_DAYS, endD)
                    if (cStart >= cEnd) return null
                    const text = rangeSelection.returnDate
                      ? `${dayLabel(rangeSelection.pickupDate)} → ${dayLabel(rangeSelection.returnDate)}`
                      : dayLabel(rangeSelection.pickupDate)
                    const room = (cEnd - cStart) * PX_PER_DAY >= (rangeSelection.returnDate ? 120 : 60)
                    return (
                      <div
                        data-testid="timeline-selection" data-vehicle={v.id}
                        data-from={rangeSelection.pickupDate} data-to={rangeSelection.returnDate ?? ''}
                        title={text}
                        style={{
                          position: 'absolute',
                          left: cStart * PX_PER_DAY + 1,
                          width: (cEnd - cStart) * PX_PER_DAY - 2,
                          top: 6,
                          height: ROW_H - 12,
                          background: 'rgb(var(--wt-select, 21 128 61) / 0.88)',
                          borderRadius: 4,
                          color: '#fff',
                          fontSize: 11,
                          fontWeight: 600,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          overflow: 'hidden',
                          whiteSpace: 'nowrap',
                          zIndex: 1,
                          pointerEvents: 'none',
                        }}
                      >
                        {room && <span data-testid="timeline-selection-text">{text}</span>}
                      </div>
                    )
                  })()}

                  {/* Shortest stay chosen and the next day free: a green arrow invites a longer trip. */}
                  {(() => {
                    if (!rangeSelection?.canExtend || rangeSelection.vehicleId !== v.id || !rangeSelection.returnDate) return null
                    const at = findDayIndex(rangeSelection.returnDate) + 1
                    if (at < 0 || at >= TOTAL_DAYS) return null
                    return (
                      <div data-testid="timeline-extend" aria-hidden="true" className="wt-nudge"
                        style={{ position: 'absolute', left: at * PX_PER_DAY + 2, top: '50%', width: PX_PER_DAY - 4, textAlign: 'center',
                          color: 'rgb(var(--wt-select, 21 128 61))', fontSize: 16, fontWeight: 800, lineHeight: 1, zIndex: 1, pointerEvents: 'none' }}>
                        →
                      </div>
                    )
                  })()}

                  {/* Mouse preview: from the day after the chosen ones up to the day under the pointer. */}
                  {(() => {
                    if (!previewTo || !rangeSelection || rangeSelection.vehicleId !== v.id) return null
                    const from = findDayIndex(rangeSelection.returnDate ?? rangeSelection.pickupDate) + 1
                    const to = findDayIndex(previewTo) + 1
                    const cStart = Math.max(0, from)
                    const cEnd = Math.min(TOTAL_DAYS, to)
                    if (from < 1 || cStart >= cEnd) return null
                    return (
                      <div data-testid="timeline-preview" data-to={previewTo}
                        style={{ position: 'absolute', left: cStart * PX_PER_DAY + 1, width: (cEnd - cStart) * PX_PER_DAY - 2, top: 6, height: ROW_H - 12,
                          background: 'rgb(var(--wt-select, 21 128 61) / 0.08)', border: '1.5px dashed rgb(var(--wt-select, 21 128 61) / 0.45)',
                          borderRadius: 4, zIndex: 1, pointerEvents: 'none' }} />
                    )
                  })()}

                  {/* Vehicle block bars */}
                  {vBlocksShown.map((bl, idx) => {
                    const startDay = dayOffset(new Date(bl.startAt))
                    const endDay = dayOffset(new Date(bl.endAt))
                    const cStart = Math.max(0, startDay)
                    const cEnd = Math.min(TOTAL_DAYS, endDay)
                    if (cStart >= cEnd) return null
                    return (
                      <div
                        key={`bl-${idx}`}
                        data-testid={bl.closed ? 'timeline-closed' : undefined}
                        title={bl.closed ? t('legend.closed') : t('legend.unavailable')}
                        style={{
                          position: 'absolute',
                          left: cStart * PX_PER_DAY,
                          width: (cEnd - cStart) * PX_PER_DAY,
                          top: 6,
                          height: ROW_H - 12,
                          background: bl.closed ? CLOSED_BG : BLOCK_BG,
                          border: bl.closed ? CLOSED_BORDER : `1px solid ${BLOCK_BORDER}`,
                          borderRadius: 3,
                          zIndex: 1,
                          pointerEvents: 'none',
                        }}
                      />
                    )
                  })}

                  {/* Booking bars */}
                  {vBookings.map((b, idx) => {
                    const startDay = dayOffset(new Date(b.pickupAt))
                    const endDay = dayOffset(new Date(b.returnAt))
                    const cStart = Math.max(0, startDay)
                    const cEnd = Math.min(TOTAL_DAYS, endDay)
                    if (cStart >= cEnd) return null
                    return (
                      <div
                        key={`b-${idx}`}
                        title={t('legend.booked')}
                        style={{
                          position: 'absolute',
                          left: cStart * PX_PER_DAY,
                          width: (cEnd - cStart) * PX_PER_DAY,
                          top: 6,
                          height: ROW_H - 12,
                          background: BOOKED_BG,
                          border: `1px solid ${BOOKED_BORDER}`,
                          borderRadius: 3,
                          zIndex: 2,
                          pointerEvents: 'none',
                        }}
                      />
                    )
                  })}
                </div>
              )
            })}
            <div style={{ borderTop: '1px solid rgb(var(--wt-border) / 0.7)' }} />
          </div>
        </div>
      </div>
    </div>
    </div>
    </div>
  )
}
