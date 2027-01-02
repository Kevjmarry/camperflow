'use client'

import { useRef, useEffect, useState } from 'react'
import { appNow, appNowMs } from '@/lib/time/appNow'
import Link from 'next/link'
import { useParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { hint } from '@/lib/ui/hint'
import type { OpsTimelineVehicle, OpsTimelineBooking } from '@/lib/staff/operations/getOpsBookingTimeline'
import { CLOSED_LABEL, sharedSpans } from '@/lib/booking/closedDays'

export interface TimelineVehicleBlock {
  id: string
  vehicleId: string
  label: string | null
  blockType?: string | null
  startAt: string
  endAt: string
  sourceReference?: string | null
  sourceType?: string | null
  syncLocked?: boolean | null
}

/** A pending booking request (widget), holding its dates until decided or expired. */
export interface TimelineRequest {
  id: string
  vehicleId: string
  pickupDate: string // yyyy-mm-dd
  returnDate: string // yyyy-mm-dd
  guestName: string
  expiresAt: string
  vehicleName?: string
}

/** "Martin Fejfar" → "Martin F." */
function shortName(name: string): string {
  const parts = name.trim().split(/\s+/)
  return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1].charAt(0)}.` : parts[0] ?? ''
}

const REQUEST_STYLE = { bg: 'rgb(234 179 8 / 0.10)', border: 'rgb(202 138 4 / 0.85)', text: 'rgb(161 98 7)' }

const BLOCK_TYPE_ICON: Record<string, string> = {
  maintenance:   '🔧',
  work:          '🛠',
  owner_use:     '🏠',
  manual_note:   '📝',
  external_hold: '🔗',
  unavailable:   '⛔',
}

interface Props {
  vehicles: OpsTimelineVehicle[]
  bookings: OpsTimelineBooking[]
  vehicleBlocks?: TimelineVehicleBlock[]
  /** Pending widget requests: faded dashed bars that open Requests. */
  requests?: TimelineRequest[]
  companyTimezone?: string
  today?: string // ISO string from server loader — frozen for demo company
  onEditBlock?: (block: TimelineVehicleBlock & { vehicleName: string }) => void
  onDeleteBlock?: (blockId: string) => void
  onCellClick?: (payload: { vehicleId: string; vehicleName: string; dateISO: string; x: number; y: number }) => void
}

const DAYS_BACK = 30
// Kevin 2026-12-14: the calendar stopped at a fixed 180 days, hiding later bookings. It now reaches
// at least 180 days ahead and always the last booking or block plus two weeks, up to two years.
const MIN_DAYS_FORWARD = 180
const MAX_DAYS_FORWARD = 730
const PAD_DAYS = 14
const PX_PER_DAY = 28
const PX_PER_HOUR = PX_PER_DAY / 24
const LEFT_COL_PX = 144
const ROW_H = 34
const DAY_BG = `repeating-linear-gradient(to right, rgb(var(--muted) / 0.03) 0, rgb(var(--muted) / 0.03) ${PX_PER_DAY}px, transparent ${PX_PER_DAY}px, transparent ${PX_PER_DAY * 2}px)`
const TODAY_L = DAYS_BACK * PX_PER_DAY

const STATUS_STYLE: Record<string, { bg: string; border: string; text: string; bgImage?: string }> = {
  draft:     { bg: 'rgb(234 179 8 / 0.13)', bgImage: 'repeating-linear-gradient(45deg, rgb(234 179 8 / 0.30) 0, rgb(234 179 8 / 0.30) 3px, transparent 3px, transparent 9px)', border: 'rgb(234 179 8 / 0.60)', text: 'rgb(var(--muted))' },
  confirmed: { bg: 'rgb(var(--success) / 0.65)', border: 'rgb(var(--success) / 0.90)', text: '#fff' },
  blocked:   { bg: 'rgb(var(--danger) / 0.22)',  border: 'rgb(var(--danger) / 0.65)',  text: '#fff' },
  on_rent:   { bg: 'rgb(var(--success) / 0.85)', border: 'rgb(var(--success))',        text: '#fff' },
  completed: { bg: 'rgb(134 155 140 / 0.13)',    border: 'rgb(134 155 140 / 0.35)',    text: 'rgb(var(--text-secondary))' }, // readable on the pale bar (demo audit)
}
const FALLBACK_STYLE = STATUS_STYLE.draft


const LEGEND_STATUSES = ['confirmed', 'on_rent', 'blocked', 'draft', 'completed'] as const
// Closed season: soft grey stripes (not a booking or a repair).
const CLOSED_BG = 'repeating-linear-gradient(135deg, rgb(var(--muted) / 0.16) 0 6px, rgb(var(--muted) / 0.05) 6px 12px)'

export default function OperationsBookingTimeline({ vehicles, bookings, vehicleBlocks = [], requests = [], companyTimezone = 'UTC', today, onEditBlock, onDeleteBlock, onCellClick }: Props) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const [mounted, setMounted] = useState(false)
  const params = useParams()
  const locale = params.locale as string
  const t = useTranslations('staff.operations.bookingTimeline')
  const tTypes = useTranslations('staff.operations.blockTypes')
  const th = useTranslations('hints')
  // Closed season (Pricing → Season calendar → Closed) is saved as a "Closed" block per van; it is
  // drawn as a grey striped band, not a red block that looks like a booking (Kevin 2026-12-25).
  const isClosed = (bl: TimelineVehicleBlock) => bl.label === CLOSED_LABEL && (bl.sourceType ?? 'manual') === 'manual'
  const anyClosed = vehicleBlocks.some(isClosed)
  const [selectedBlock, setSelectedBlock] = useState<(TimelineVehicleBlock & { vehicleName: string }) | null>(null)
  const [deleteConfirming, setDeleteConfirming] = useState(false)

  useEffect(() => { setMounted(true) }, [])

  // Scroll so 5 days before today is at the left edge on first render.
  // Depends on `mounted` because the ref is null until the timeline renders.
  useEffect(() => {
    if (mounted && scrollRef.current) {
      scrollRef.current.scrollLeft = (DAYS_BACK - 5) * PX_PER_DAY
    }
  }, [mounted])

  // How far the timeline is scrolled: a bar that starts before the left edge keeps its name
  // readable by moving the name to the visible part of the bar (was cut: "atteo Rossi").
  const [scrollX, setScrollX] = useState(0)
  useEffect(() => {
    const el = scrollRef.current
    if (!mounted || !el) return
    let frame = 0
    const read = () => { frame = 0; setScrollX(el.scrollLeft) }
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(read) }
    read()
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => { el.removeEventListener('scroll', onScroll); if (frame) cancelAnimationFrame(frame) }
  }, [mounted])
  /** Left padding for a bar's name: past the hidden part of the bar, keeping room for a few letters. */
  const labelPad = (barLeft: number, barWidth: number) => 4 + Math.max(0, Math.min(scrollX - barLeft, barWidth - 48))

  if (!mounted) return null

  const now = today ? new Date(today) : appNow()

  // Compute company-local midnight for today by subtracting elapsed time since
  // midnight in the company timezone (no library needed — Intl gives us hh/mm/ss).
  const tzTimeParts = new Intl.DateTimeFormat('en-GB', {
    timeZone: companyTimezone,
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(now)
  const tzH = +(tzTimeParts.find(p => p.type === 'hour')!.value)
  const tzM = +(tzTimeParts.find(p => p.type === 'minute')!.value)
  const tzS = +(tzTimeParts.find(p => p.type === 'second')!.value)
  const todayMidnight = new Date(now.getTime() - (tzH * 3600 + tzM * 60 + tzS) * 1000 - now.getMilliseconds())

  const windowStart = new Date(todayMidnight)
  windowStart.setTime(windowStart.getTime() - DAYS_BACK * 86_400_000)

  // How far ahead: far enough for the last booking or block (see MIN/MAX_DAYS_FORWARD).
  const lastEndMs = Math.max(
    bookings.reduce((m, b) => Math.max(m, new Date(b.returnAt).getTime() || 0), 0),
    vehicleBlocks.reduce((m, bl) => Math.max(m, new Date(bl.endAt).getTime() || 0), 0),
    requests.reduce((m, r) => Math.max(m, Date.parse(`${r.returnDate}T12:00:00Z`) || 0), 0),
  )
  const daysForward = Math.min(MAX_DAYS_FORWARD, Math.max(MIN_DAYS_FORWARD, Math.ceil((lastEndMs - todayMidnight.getTime()) / 86_400_000) + PAD_DAYS))
  const TOTAL_DAYS = DAYS_BACK + daysForward
  const TIMELINE_PX = TOTAL_DAYS * PX_PER_DAY

  /** Company-local midnight of a yyyy-mm-dd date (same noon-UTC trick as the month markers). */
  function localMidnight(ymd: string): Date {
    const [y, m, d] = ymd.split('-').map(Number)
    const noon = Date.UTC(y, m - 1, d, 12, 0, 0, 0)
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: companyTimezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(new Date(noon))
    const g = (k: string) => +(p.find(x => x.type === k)!.value)
    return new Date(noon - ((g('hour') % 24) * 3600 + g('minute') * 60 + g('second')) * 1000)
  }
  const nowMs = appNowMs()
  const liveRequests = requests.filter((r) => Date.parse(r.expiresAt) > nowMs)

  function dayOffset(date: Date): number {
    return (date.getTime() - windowStart.getTime()) / 86_400_000
  }

  // Month boundary markers — use company-timezone year/month/day via Intl; no browser-local
  // Date mutators (setDate/setMonth/getMonth operate in browser tz, not companyTimezone).
  // For each month boundary, midnight of the 1st is computed with the same
  // "noon UTC minus elapsed-since-midnight-in-tz" trick used for todayMidnight.
  const monthMarkers: { label: string; leftPct: number }[] = []
  {
    const wsParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: companyTimezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(windowStart)
    let mYear  = +(wsParts.find(p => p.type === 'year')!.value)
    let mMonth = +(wsParts.find(p => p.type === 'month')!.value) // 1-based
    const mDay = +(wsParts.find(p => p.type === 'day')!.value)
    // If windowStart is not already the 1st, start from the next month
    if (mDay > 1) { if (++mMonth > 12) { mMonth = 1; mYear++ } }
    // Speed (Kevin 2026-12-24): build each date formatter once, not once per month or day.
    const timeFmt = new Intl.DateTimeFormat('en-GB', {
      timeZone: companyTimezone, hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    })
    const monthFmt = new Intl.DateTimeFormat('en-GB', { month: 'short', year: '2-digit', timeZone: companyTimezone })
    while (true) {
      // Noon UTC on the 1st is always the same calendar day in any timezone (offsets ≤ ±11 h),
      // so "noon minus elapsed hours/minutes/seconds in company tz" reliably gives that day's midnight.
      const noon = Date.UTC(mYear, mMonth - 1, 1, 12, 0, 0, 0)
      const np = timeFmt.formatToParts(new Date(noon))
      const nh = +(np.find(p => p.type === 'hour')!.value)
      const nm = +(np.find(p => p.type === 'minute')!.value)
      const ns = +(np.find(p => p.type === 'second')!.value)
      const firstMs = noon - (nh * 3600 + nm * 60 + ns) * 1000
      const off = (firstMs - windowStart.getTime()) / 86_400_000
      if (off >= TOTAL_DAYS) break
      if (off >= 0) {
        monthMarkers.push({
          label: monthFmt.format(new Date(firstMs)),
          leftPct: (off / TOTAL_DAYS) * 100,
        })
      }
      if (++mMonth > 12) { mMonth = 1; mYear++ }
    }
  }

  const todayPct = ((DAYS_BACK + 0.5) / TOTAL_DAYS) * 100

  // Day markers — one per day, centered in each column
  const dayMarkers: { label: string; leftPx: number; isToday: boolean }[] = []
  const weekendOffsets: number[] = []
  const weekdayFmt = new Intl.DateTimeFormat('en-US', { timeZone: companyTimezone, weekday: 'short' })
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: companyTimezone, day: 'numeric' })
  for (let d = 0; d < TOTAL_DAYS; d += 1) {
    const date = new Date(windowStart.getTime() + d * 86_400_000)
    const dayNum = dayFmt.format(date)
    dayMarkers.push({ label: dayNum, leftPx: (d + 0.5) * PX_PER_DAY, isToday: d === DAYS_BACK })
    if (weekdayFmt.format(date) === 'Sun') weekendOffsets.push(d * PX_PER_DAY)
  }

  const bookingsByVehicle = new Map<string, OpsTimelineBooking[]>()
  for (const b of bookings) {
    if (!bookingsByVehicle.has(b.vehicleId)) bookingsByVehicle.set(b.vehicleId, [])
    bookingsByVehicle.get(b.vehicleId)!.push(b)
  }

  const requestsByVehicle = new Map<string, TimelineRequest[]>()
  for (const r of liveRequests) {
    if (!requestsByVehicle.has(r.vehicleId)) requestsByVehicle.set(r.vehicleId, [])
    requestsByVehicle.get(r.vehicleId)!.push(r)
  }

  const blocksByVehicle = new Map<string, TimelineVehicleBlock[]>()
  for (const bl of vehicleBlocks) {
    if (!blocksByVehicle.has(bl.vehicleId)) blocksByVehicle.set(bl.vehicleId, [])
    blocksByVehicle.get(bl.vehicleId)!.push(bl)
  }

  // Closed for every van at once (the company's closed season): one grey band across all rows
  // instead of a "Closed" bar on each van (Kevin 2026-12-25).
  const companyClosed = vehicles.length >= 2
    ? sharedSpans(vehicles.map((v) => (blocksByVehicle.get(v.id) ?? []).filter(isClosed)
        .map((bl) => [new Date(bl.startAt).getTime(), new Date(bl.endAt).getTime()] as [number, number])))
    : []
  const inCompanyClosed = (bl: TimelineVehicleBlock) => isClosed(bl) && companyClosed.some(([a, b]) =>
    a <= new Date(bl.startAt).getTime() && b >= new Date(bl.endAt).getTime())

  // When nothing falls inside the window, say so and point to the nearest booking.
  const windowEndMs = windowStart.getTime() + TOTAL_DAYS * 86_400_000
  const overlapsWindow = (a: string, b: string) => new Date(b).getTime() > windowStart.getTime() && new Date(a).getTime() < windowEndMs
  const nothingInWindow = !bookings.some((b) => overlapsWindow(b.pickupAt, b.returnAt))
    && !vehicleBlocks.some((bl) => overlapsWindow(bl.startAt, bl.endAt))
    && !liveRequests.length
  let nearestBooking: OpsTimelineBooking | null = null
  if (nothingInWindow) {
    const sorted = [...bookings].sort((a, b) => a.pickupAt.localeCompare(b.pickupAt))
    nearestBooking = sorted.find((b) => new Date(b.pickupAt).getTime() >= windowEndMs) ?? sorted[sorted.length - 1] ?? null
  }

  if (vehicles.length === 0) {
    return (
      <div className="surface ops-tl-outer" style={{ padding: 'var(--space-6)' }}>
        <h2 style={{ fontSize: '18px', margin: '0 0 var(--space-4)', color: 'rgb(var(--text))' }}>
          {t('title')}
        </h2>
        <p style={{ fontSize: '14px', color: 'rgb(var(--muted))' }}>{t('empty')}</p>
      </div>
    )
  }

  return (
    <div className="surface ops-tl-outer">
      <style>{`
        .ops-tl-outer { padding: var(--space-6); }
        @media (max-width: 480px) {
          .ops-tl-outer { padding: var(--space-3); width: calc(100% + 2 * var(--space-4)); margin-left: calc(-1 * var(--space-4)); border-radius: 0 !important; border: none !important; box-shadow: 0 -1px 0 rgb(var(--border) / 0.5), 0 1px 0 rgb(var(--border) / 0.5) !important; }
          .ops-tl-label-col { width: 80px !important; box-shadow: 6px 0 0 rgb(var(--surface)); }
          .ops-tl-day-row { margin-bottom: 0 !important; }
        }
      `}</style>

      {/* Header + legend */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 'var(--space-3)', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
        <h2 style={{ fontSize: '18px', margin: 0, color: 'rgb(var(--text))' }}>
          {t('title')}
        </h2>
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          {LEGEND_STATUSES.map((status) => {
            const s = STATUS_STYLE[status]
            const labelKey = status === 'on_rent' ? 'onRent' : status === 'draft' ? 'pending' : status
            return (
              <span key={status} style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'rgb(var(--muted))' }}>
                <span style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, backgroundColor: s.bg, backgroundImage: s.bgImage, border: `1px solid ${s.border}`, display: 'inline-block' }} />
                {t(`legend.${labelKey}`)}
              </span>
            )
          })}
          {anyClosed && (
            <span data-testid="timeline-legend-closed" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'rgb(var(--muted))' }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, background: CLOSED_BG, border: '1px dashed rgb(var(--muted) / 0.6)', display: 'inline-block' }} />
              {t('legend.closed')}
            </span>
          )}
          {liveRequests.length > 0 && (
            <span data-testid="timeline-legend-request" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '12px', color: 'rgb(var(--muted))' }}>
              <span style={{ width: 10, height: 10, borderRadius: 2, flexShrink: 0, backgroundColor: REQUEST_STYLE.bg, border: `1px dashed ${REQUEST_STYLE.border}`, display: 'inline-block' }} />
              {t('legend.request')}
            </span>
          )}
        </div>
      </div>

      {nothingInWindow && (
        <p data-testid="timeline-empty-window" style={{ fontSize: '12px', color: 'rgb(var(--muted))', margin: '0 0 var(--space-2)' }}>
          {t('noneInWindow')}
          {nearestBooking && (
            <>
              {' '}
              <Link data-testid="timeline-nearest-booking" href={`/${locale}/staff/bookings/${nearestBooking.id}`} style={{ color: 'rgb(var(--brand))' }}>
                {t('openNearest', {
                  number: nearestBooking.bookingNumber,
                  date: new Date(nearestBooking.pickupAt).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: companyTimezone }),
                })}
              </Link>
            </>
          )}
        </p>
      )}

      {/* Vehicle names sit outside the scroller so they never scroll away. */}
      <div style={{ display: 'flex' }}>
        <div className="ops-tl-label-col" data-testid="timeline-vehicle-names" style={{ width: LEFT_COL_PX, flexShrink: 0 }}>
          <div style={{ height: '16px' }} />
          <div className="ops-tl-day-row" style={{ height: '16px', marginBottom: '2px' }} />
            {vehicles.map((v, i) => (
              <div
                key={v.id}
                style={{
                  height: ROW_H,
                  display: 'flex',
                  alignItems: 'center',
                  borderTop: '1px solid rgb(var(--border) / 0.7)',
                  background: i % 2 !== 0 ? 'rgb(var(--muted) / 0.04)' : 'transparent',
                }}
              >
                <span
                  style={{
                    fontSize: '12px',
                    fontWeight: 500,
                    color: 'rgb(var(--text))',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                    paddingRight: '8px',
                    maxWidth: '100%',
                  }}
                >
                  {v.name}
                </span>
              </div>
            ))}
            <div style={{ borderTop: '1px solid rgb(var(--border) / 0.7)' }} />
        </div>

      {/* Scrollable timeline */}
      <div ref={scrollRef} data-testid="timeline-scroll" tabIndex={0} role="region" aria-label={t('scrollLabel')} style={{ flex: 1, minWidth: 0, overflowX: 'auto', overscrollBehaviorX: 'contain' }}>
        <div style={{ width: `${TIMELINE_PX}px` }} data-testid="timeline-track" data-days-forward={daysForward}>

          {/* Month header row */}
          <div style={{ position: 'relative', height: '16px' }}>
            {monthMarkers.map(({ label, leftPct }) => (
              <div
                key={label}
                style={{
                  position: 'absolute',
                  left: `${leftPct}%`,
                  fontSize: '11px',
                  color: 'rgb(var(--muted))',
                  whiteSpace: 'nowrap',
                  userSelect: 'none',
                }}
              >
                {label}
              </div>
            ))}
          </div>

          {/* Day numbers row */}
          <div className="ops-tl-day-row" style={{ position: 'relative', height: '16px', marginBottom: '2px' }}>
            {dayMarkers.map(({ label, leftPx, isToday }) => (
              <div
                key={leftPx}
                style={{
                  position: 'absolute',
                  left: `${leftPx}px`,
                  transform: 'translateX(-50%)',
                  fontSize: '11px',
                  fontWeight: isToday ? 700 : undefined,
                  color: isToday ? 'rgb(var(--brand-hover))' : 'rgb(var(--muted))',
                  userSelect: 'none',
                }}
              >
                {label}
              </div>
            ))}
          </div>

            {/* Bar area — explicit zIndex:0 keeps bars in their own stacking context */}
            <div style={{ position: 'relative', zIndex: 0 }}>

              {/* Today column highlight — separate overlay so it never breaks row background layers */}
              <div style={{ position: 'absolute', top: 0, bottom: 0, left: TODAY_L, width: PX_PER_DAY, background: 'rgb(var(--brand) / 0.18)', pointerEvents: 'none', zIndex: 0 }} />

              {companyClosed.map(([a, b]) => {
                const cStart = Math.max(0, dayOffset(new Date(a)))
                const cEnd = Math.min(TOTAL_DAYS, dayOffset(new Date(b)))
                if (cStart >= cEnd) return null
                return (
                  <div key={`cc-${a}`} data-testid="ops-tl-company-closed" title={t('legend.closed')}
                    style={{ position: 'absolute', top: 0, bottom: 0, left: cStart * PX_PER_DAY, width: (cEnd - cStart) * PX_PER_DAY,
                      background: CLOSED_BG, borderLeft: '1px dashed rgb(var(--muted) / 0.6)', borderRight: '1px dashed rgb(var(--muted) / 0.6)',
                      zIndex: 1, pointerEvents: 'none', overflow: 'hidden' }}>
                    <span style={{ position: 'sticky', left: 4, display: 'inline-block', marginTop: 4, padding: '0 6px', fontSize: 11, fontWeight: 600,
                      color: 'rgb(var(--text))', background: 'rgb(var(--surface) / 0.85)', borderRadius: 4, whiteSpace: 'nowrap' }}>{t('legend.closed')}</span>
                  </div>
                )
              })}

              {vehicles.map((v, i) => {
                const vBookings = bookingsByVehicle.get(v.id) ?? []
                const vBlocks = (blocksByVehicle.get(v.id) ?? []).filter((bl) => !inCompanyClosed(bl))
                return (
                  <div
                    key={v.id}
                    data-testid="timeline-row"
                    style={{
                      height: ROW_H,
                      position: 'relative',
                      borderTop: '1px solid rgb(var(--border) / 0.7)',
                      background: i % 2 !== 0 ? `${DAY_BG}, rgb(var(--muted) / 0.04)` : DAY_BG,
                      cursor: onCellClick ? 'cell' : undefined,
                    }}
                    onClick={onCellClick ? (e: React.MouseEvent<HTMLDivElement>) => {
                      if (e.target !== e.currentTarget) return
                      const bar = e.currentTarget.getBoundingClientRect()
                      // In CSS pixels, also with a larger text size (A+), where the screen box is zoomed.
                      const xInBar = (e.clientX - bar.left) * (bar.width > 0 ? e.currentTarget.offsetWidth / bar.width : 1)
                      const dayIdx = Math.max(0, Math.floor(xInBar / PX_PER_DAY))
                      const clicked = new Date(windowStart.getTime() + dayIdx * 86_400_000)
                      onCellClick({ vehicleId: v.id, vehicleName: v.name, dateISO: clicked.toLocaleDateString('en-CA', { timeZone: companyTimezone }), x: e.clientX, y: e.clientY })
                    } : undefined}
                  >
                    {weekendOffsets.map((leftPx) => (
                      <div key={leftPx} style={{ position: 'absolute', top: 0, bottom: 0, left: leftPx, width: PX_PER_DAY, background: '#f3f0ff', pointerEvents: 'none', zIndex: 0 }} />
                    ))}
                    {vBlocks.map((bl) => {
                      const startDay = dayOffset(new Date(bl.startAt))
                      const endDay = dayOffset(new Date(bl.endAt))
                      const cStart = Math.max(0, startDay)
                      const cEnd = Math.min(TOTAL_DAYS, endDay)
                      if (cStart >= cEnd) return null
                      const blS = new Date(bl.startAt).getTime()
                      const blE = new Date(bl.endAt).getTime()
                      const hasBookingOverlap = vBookings.some(
                        b => new Date(b.pickupAt).getTime() < blE && new Date(b.returnAt).getTime() > blS
                      )
                      const typeLabel = bl.blockType
                        ? tTypes(bl.blockType as Parameters<typeof tTypes>[0])
                        : t('legend.vehicleBlock')
                      const typeIcon = BLOCK_TYPE_ICON[bl.blockType ?? ''] ?? '⛔'
                      const closed = isClosed(bl)
                      const displayLabel = closed ? t('legend.closed') : bl.label
                        ? `${typeIcon} ${bl.label}`
                        : `${typeIcon} ${typeLabel}`
                      const tooltipText = hasBookingOverlap
                        ? t('legend.staleBlock', { label: bl.label ?? typeLabel })
                        : `${typeLabel}${bl.label ? ` · ${bl.label}` : ''}`
                      return (
                        <div
                          key={bl.id}
                          data-testid={closed ? 'ops-tl-closed' : 'ops-tl-block'}
                          title={closed ? t('legend.closed') : tooltipText}
                          onClick={hasBookingOverlap ? undefined : () => setSelectedBlock({ ...bl, vehicleName: v.name })}
                          style={{
                            position: 'absolute',
                            left: `${cStart * PX_PER_DAY}px`,
                            width: `${(cEnd - cStart) * PX_PER_DAY}px`,
                            top: '5px',
                            height: `${ROW_H - 10}px`,
                            background: closed ? CLOSED_BG : STATUS_STYLE.blocked.bg,
                            border: closed ? '1px dashed rgb(var(--muted) / 0.6)' : `1px solid ${STATUS_STYLE.blocked.border}`,
                            borderRadius: '3px',
                            overflow: 'hidden',
                            zIndex: 1,
                            pointerEvents: hasBookingOverlap ? 'none' : 'auto',
                            cursor: hasBookingOverlap ? 'default' : 'pointer',
                            opacity: hasBookingOverlap ? 0.35 : 1,
                          }}
                        >
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 500,
                              color: closed ? 'rgb(var(--text))' : STATUS_STYLE.blocked.text,
                              paddingLeft: `${labelPad(cStart * PX_PER_DAY, (cEnd - cStart) * PX_PER_DAY)}px`,
                              paddingTop: '2px',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {displayLabel}
                          </span>
                        </div>
                      )
                    })}
                    {vBookings.map((b) => {
                      const pickupDate = new Date(b.pickupAt)
                      const returnDate = new Date(b.returnAt)
                      const startDay = dayOffset(pickupDate)
                      const endDay = dayOffset(returnDate)
                      const cStart = Math.max(0, startDay)
                      const cEnd = Math.min(TOTAL_DAYS, endDay)
                      if (cStart >= cEnd) return null
                      const s = STATUS_STYLE[b.status] ?? FALLBACK_STYLE
                      const label = (b.customerName || b.bookingNumber || '').replace(/^(\[\?\]|\?)\s*/, '')
                      return (
                        <Link
                          key={b.id}
                          href={`/${locale}/staff/bookings/${b.id}`}
                          title={`${label}\n${b.status}`}
                          style={{
                            position: 'absolute',
                            left: `${cStart * PX_PER_DAY}px`,
                            width: `${(cEnd - cStart) * PX_PER_DAY}px`,
                            top: '5px',
                            height: `${ROW_H - 10}px`,
                            backgroundColor: s.bg,
                            backgroundImage: s.bgImage,
                            border: `1px solid ${s.border}`,
                            borderRadius: '3px',
                            overflow: 'hidden',
                            zIndex: 1,
                            cursor: 'pointer',
                            textDecoration: 'none',
                          }}
                        >
                          <span
                            data-testid="ops-tl-booking-label"
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 500,
                              color: s.text,
                              paddingLeft: `${labelPad(cStart * PX_PER_DAY, (cEnd - cStart) * PX_PER_DAY)}px`,
                              paddingTop: '2px',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {label}
                          </span>
                        </Link>
                      )
                    })}
                    {(requestsByVehicle.get(v.id) ?? []).map((r) => {
                      const cStart = Math.max(0, dayOffset(localMidnight(r.pickupDate)))
                      const cEnd = Math.min(TOTAL_DAYS, dayOffset(localMidnight(r.returnDate)))
                      if (cStart >= cEnd) return null
                      const name = shortName(r.guestName)
                      const fmt = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
                      const hours = Math.max(1, Math.ceil((Date.parse(r.expiresAt) - nowMs) / 3_600_000))
                      return (
                        <Link
                          key={`req-${r.id}`}
                          href={`/${locale}/staff/requests`}
                          data-testid="timeline-request"
                          data-request-id={r.id}
                          title={t('requestTitle', { name: r.guestName, from: fmt(r.pickupDate), to: fmt(r.returnDate), hours })}
                          style={{
                            position: 'absolute',
                            left: `${cStart * PX_PER_DAY}px`,
                            width: `${(cEnd - cStart) * PX_PER_DAY}px`,
                            top: '5px',
                            height: `${ROW_H - 10}px`,
                            backgroundColor: REQUEST_STYLE.bg,
                            border: `1px dashed ${REQUEST_STYLE.border}`,
                            borderRadius: '3px',
                            overflow: 'hidden',
                            zIndex: 1,
                            cursor: 'pointer',
                            textDecoration: 'none',
                          }}
                        >
                          <span
                            style={{
                              display: 'block',
                              fontSize: '11px',
                              fontWeight: 500,
                              color: REQUEST_STYLE.text,
                              paddingLeft: `${labelPad(cStart * PX_PER_DAY, (cEnd - cStart) * PX_PER_DAY)}px`,
                              paddingTop: '2px',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {t('requestLabel', { name })}
                          </span>
                        </Link>
                      )
                    })}
                  </div>
                )
              })}
              <div style={{ borderTop: '1px solid rgb(var(--border) / 0.7)' }} />
            </div>
          </div>
        </div>
      </div>

      <p style={{ marginTop: 'var(--space-2)', fontSize: '12px', color: 'rgb(var(--muted))', margin: 'var(--space-2) 0 0' }}>
        {t('footerHint')}
      </p>

      {selectedBlock && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgb(0 0 0 / 0.45)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          onClick={() => setSelectedBlock(null)}
        >
          <div
            style={{ background: 'rgb(var(--surface))', border: '1px solid rgb(var(--border))', borderRadius: 'var(--radius-lg)', padding: 'var(--space-6)', minWidth: '280px', maxWidth: '400px', width: '90vw', boxShadow: 'var(--shadow-lg)' }}
            onClick={e => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 'var(--space-4)' }}>
              <div>
                <div style={{ fontSize: '12px', color: 'rgb(var(--muted))', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: '4px' }}>
                  {t('legend.vehicleBlock')}
                </div>
                <div style={{ fontSize: '16px', fontWeight: 600, color: 'rgb(var(--text))' }}>
                  {selectedBlock.vehicleName}
                </div>
              </div>
              <button
                onClick={() => setSelectedBlock(null)}
                style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '2px 6px', color: 'rgb(var(--muted))', fontSize: '16px', lineHeight: 1 }}
                aria-label="Close"
              >
                ✕
              </button>
            </div>

            {/* Type */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginBottom: 'var(--space-2)' }}>
              <span style={{ fontSize: '15px' }}>{BLOCK_TYPE_ICON[selectedBlock.blockType ?? ''] ?? '⛔'}</span>
              <span style={{ fontSize: '13px', fontWeight: 500, color: 'rgb(var(--text))' }}>
                {selectedBlock.blockType ? tTypes(selectedBlock.blockType as Parameters<typeof tTypes>[0]) : t('legend.vehicleBlock')}
              </span>
            </div>

            {/* Label */}
            {selectedBlock.label && (
              <div style={{ fontSize: '13px', color: 'rgb(var(--muted))', marginBottom: 'var(--space-3)' }}>
                {selectedBlock.label}
              </div>
            )}

            {/* Imported / Edited badge */}
            {selectedBlock.sourceType && selectedBlock.sourceType !== 'manual' && (
              <div style={{ marginBottom: 'var(--space-2)' }}>
                <span style={{ fontSize: '12px', padding: '2px 6px', borderRadius: '4px', background: 'rgb(var(--muted) / 0.12)', color: 'rgb(var(--muted))', fontWeight: 500 }}>
                  {selectedBlock.syncLocked ? t('modal.editedBadge') : t('modal.importedBadge')}
                </span>
              </div>
            )}

            {/* Dates */}
            <div style={{ borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div style={{ display: 'flex', gap: '8px', fontSize: '12px' }}>
                <span style={{ color: 'rgb(var(--muted))', minWidth: '32px' }}>{t('modal.from')}</span>
                <span style={{ color: 'rgb(var(--text))' }}>
                  {new Date(selectedBlock.startAt).toLocaleString('en-GB', { timeZone: companyTimezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <div style={{ display: 'flex', gap: '8px', fontSize: '12px' }}>
                <span style={{ color: 'rgb(var(--muted))', minWidth: '32px' }}>{t('modal.to')}</span>
                <span style={{ color: 'rgb(var(--text))' }}>
                  {new Date(selectedBlock.endAt).toLocaleString('en-GB', { timeZone: companyTimezone, day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                </span>
              </div>
              <div style={{ marginTop: '2px', fontSize: '12px', color: 'rgb(var(--muted))' }}>
                {t('modal.durationDays', { days: Math.round((new Date(selectedBlock.endAt).getTime() - new Date(selectedBlock.startAt).getTime()) / 86_400_000) })}
              </div>
            </div>

            {/* Source reference */}
            {selectedBlock.sourceReference && (
              <div style={{ marginTop: 'var(--space-3)', fontSize: '12px', color: 'rgb(var(--muted))', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-2)', wordBreak: 'break-all' }}>
                {t('modal.sourceTypeLabel')}: {selectedBlock.sourceReference}
              </div>
            )}

            {/* Edit / Delete — edit available for all blocks; delete only for manual or sync_locked */}
            {(onEditBlock || onDeleteBlock) && (
              <div style={{ marginTop: 'var(--space-4)', borderTop: '1px solid rgb(var(--border))', paddingTop: 'var(--space-3)', display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {!deleteConfirming ? (
                  <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                    {onEditBlock && (
                      <button
                        className="btn btn-secondary"
                        style={{ flex: 1, fontSize: '14px' }}
                        onClick={() => { onEditBlock(selectedBlock); setSelectedBlock(null); setDeleteConfirming(false) }}
                        {...hint(th('opBlockEdit'))}
                      >
                        {t('modal.edit')}
                      </button>
                    )}
                    {onDeleteBlock && (selectedBlock.sourceType === 'manual' || selectedBlock.syncLocked) && (
                      <button
                        className="btn btn-danger"
                        style={{ flex: 1, fontSize: '14px' }}
                        onClick={() => setDeleteConfirming(true)}
                        {...hint(th('opBlockDeleteAsk'))}
                      >
                        {t('modal.delete')}
                      </button>
                    )}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                    <div style={{ fontSize: '13px', color: 'rgb(var(--error))' }}>{t('modal.deleteConfirm')}</div>
                    <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                      <button
                        className="btn btn-secondary"
                        style={{ flex: 1, fontSize: '13px' }}
                        onClick={() => setDeleteConfirming(false)}
                      >
                        {t('modal.cancel')}
                      </button>
                      <button
                        className="btn btn-danger"
                        style={{ flex: 1, fontSize: '13px' }}
                        onClick={() => { onDeleteBlock!(selectedBlock.id); setSelectedBlock(null); setDeleteConfirming(false) }}
                      >
                        {t('modal.delete')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
