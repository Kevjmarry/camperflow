'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useLocale, useTranslations } from 'next-intl'
import { dateMarksLoader, type DayMark } from '@/lib/ui/dateMarks'

// One calendar for every date field on the staff screens (Kevin 2027-01-02: "make sure the best
// possible calendar is used for all calendar uses"). Mounted once in the staff layout, like the
// hint layer: a click (or tap) on any date or date-and-time field opens this calendar instead of
// the browser's own. The field itself stays a normal field, so typing a date still works and every
// page keeps its own rules (min / max, what happens on change).
//
//   * Monday first, month names in the app language, Today and Clear.
//   * From–to pairs: two fields that share data-date-range="<id>" (first = from, second = to) get
//     one calendar: click the start, then the end; the days between are shaded. Two months side by
//     side on a wide screen.
//   * Day marks: data-date-marks="<key>" shows what a page says about each day (lib/ui/dateMarks.ts).
//   * Date-and-time fields keep their time; only the day changes.

type Field = HTMLInputElement
const SELECTOR = 'input[type="date"], input[type="datetime-local"]'
const WIDE_PX = 640
const pad = (n: number) => String(n).padStart(2, '0')
const iso = (y: number, m: number, d: number) => `${y}-${pad(m + 1)}-${pad(d)}`
const datePart = (v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : '')
const todayIso = () => { const n = new Date(); return iso(n.getFullYear(), n.getMonth(), n.getDate()) }
const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)

/** Set a field's value the way typing does, so the page's own onChange runs. */
function setFieldValue(el: Field, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
  el.dispatchEvent(new Event('change', { bubbles: true }))
}

function withDay(el: Field, day: string): string {
  if (el.type !== 'datetime-local') return day
  const time = /T(\d{2}:\d{2})/.exec(el.value)?.[1] ?? el.dataset.defaultTime ?? '12:00'
  return day ? `${day}T${time}` : ''
}

function pairOf(el: Field): { from: Field; to: Field } | null {
  const id = el.dataset.dateRange
  if (!id) return null
  const all = Array.from(document.querySelectorAll<Field>(`[data-date-range="${CSS.escape(id)}"]`)).filter((x) => x.matches(SELECTOR) && x.getClientRects().length > 0) // on screen only
  return all.length === 2 ? { from: all[0], to: all[1] } : null
}

interface Open {
  el: Field
  pair: { from: Field; to: Field } | null
  /** Range only: which end the next click sets. */
  phase: 'start' | 'end'
  year: number
  month: number
  box: { top: number; left: number } | null // null = centred (narrow screens)
}

export default function DateLayer() {
  const locale = useLocale()
  const t = useTranslations('datePop')
  const [open, setOpen] = useState<Open | null>(null)
  const [tick, setTick] = useState(0) // field values changed: read them again
  const [hover, setHover] = useState<string | null>(null)
  const [marks, setMarks] = useState<{ key: string; days: Record<string, DayMark> }>({ key: '', days: {} })
  const popRef = useRef<HTMLDivElement>(null)
  const ours = useRef(false) // the value change in progress is this calendar's own
  const openRef = useRef<Open | null>(null)
  useEffect(() => { openRef.current = open }, [open])

  const close = useCallback(() => { setOpen(null); setHover(null) }, [])

  const show = useCallback((el: Field) => {
    const pair = pairOf(el)
    const current = datePart(el.value) || (pair ? datePart(pair.from.value) : '') || todayIso()
    const [y, m] = current.split('-').map(Number)
    const wide = window.innerWidth >= WIDE_PX
    const r = el.getBoundingClientRect()
    const width = pair && wide ? 560 : 290
    setOpen({
      el, pair,
      phase: pair && el === pair.to && datePart(pair.from.value) ? 'end' : 'start',
      year: y, month: m - 1,
      box: wide ? {
        top: r.bottom + window.scrollY + 4,
        left: Math.max(8, Math.min(r.left + window.scrollX, window.scrollX + document.documentElement.clientWidth - width - 8)),
      } : null,
    })
    setHover(null)
  }, [])

  useEffect(() => {
    const field = (target: EventTarget | null): Field | null => {
      const el = target instanceof Element ? target.closest<Field>(SELECTOR) : null
      return el && !el.disabled && !el.readOnly && el.closest('[data-zone="staff"]') && !el.closest('[data-native-date]') ? el : null
    }
    // A click opens this calendar; preventDefault keeps the browser's own picker shut.
    const onClick = (e: MouseEvent) => {
      const el = field(e.target)
      if (!el) return
      e.preventDefault()
      if (openRef.current?.el === el) return
      show(el)
    }
    // Touch: the phone's picker opens on focus, so a tap never reaches the field. A finger that
    // moved was scrolling the page, not tapping.
    let touchAt: { x: number; y: number } | null = null
    const onTouchStart = (e: TouchEvent) => {
      const p = e.touches[0]
      touchAt = p && field(e.target) ? { x: p.clientX, y: p.clientY } : null
    }
    const onTouchEnd = (e: TouchEvent) => {
      const el = field(e.target)
      const p = e.changedTouches[0]
      const tapped = !!touchAt && !!p && Math.abs(p.clientX - touchAt.x) < 10 && Math.abs(p.clientY - touchAt.y) < 10
      touchAt = null
      if (!el || !tapped) return
      e.preventDefault()
      show(el)
    }
    const onPointerDown = (e: PointerEvent) => {
      const o = openRef.current
      if (!o) return
      const target = e.target as Node
      if (popRef.current?.contains(target)) return
      if (target instanceof Element && target.closest(SELECTOR) === o.el) return
      close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && openRef.current) { e.stopPropagation(); close(); return }
      const el = field(e.target)
      if (el && e.altKey && e.key === 'ArrowDown') { e.preventDefault(); show(el) }
      // Space opens the browser's picker on some browsers: ours instead.
      if (el && e.key === ' ') { e.preventDefault(); show(el) }
    }
    // Typed (or filled by the page) while open: the person is typing, so the calendar steps aside.
    const onInput = (e: Event) => {
      const o = openRef.current
      if (!o) return
      if (ours.current) { setTick((n) => n + 1); return }
      if (e.target === o.el) close()
    }
    // A scrolling box inside the page would leave the calendar behind.
    const onScroll = (e: Event) => {
      const o = openRef.current
      if (o?.box && e.target !== document && e.target instanceof Node && e.target.contains(o.el)) close()
    }
    document.addEventListener('click', onClick, true)
    document.addEventListener('touchstart', onTouchStart, { capture: true, passive: true })
    document.addEventListener('touchend', onTouchEnd, { capture: true, passive: false })
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('input', onInput, true)
    document.addEventListener('scroll', onScroll, true)
    return () => {
      document.removeEventListener('click', onClick, true)
      document.removeEventListener('touchstart', onTouchStart, true)
      document.removeEventListener('touchend', onTouchEnd, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('input', onInput, true)
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [show, close])

  // The field left the page (navigation, a closed dialog): close.
  useEffect(() => {
    if (!open) return
    const id = window.setInterval(() => { if (!open.el.isConnected) close() }, 500)
    return () => window.clearInterval(id)
  }, [open, close])

  const months = open ? (open.pair && open.box ? 2 : 1) : 0
  const marksKey = open?.el.dataset.dateMarks ?? open?.pair?.from.dataset.dateMarks ?? ''
  const viewKey = open ? `${marksKey}|${open.year}-${open.month}|${months}` : ''

  // Day marks for the months on screen.
  useEffect(() => {
    if (!open || !marksKey) return
    const loader = dateMarksLoader(marksKey)
    if (!loader) return
    let alive = true
    const last = new Date(Date.UTC(open.year, open.month + months, 0))
    loader(iso(open.year, open.month, 1), last.toISOString().slice(0, 10))
      .then((days) => { if (alive) setMarks({ key: viewKey, days }) }, () => { /* no marks: the calendar still works */ })
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey])

  const weekdays = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    return Array.from({ length: 7 }, (_, i) => fmt.format(new Date(2024, 0, 1 + i))) // 2024-01-01 is a Monday
  }, [locale])
  const monthFmt = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'long', year: 'numeric' }), [locale])
  const dayFmt = useMemo(() => new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }), [locale])

  if (!open) return null
  void tick

  const { el, pair } = open
  const from = pair ? datePart(pair.from.value) : ''
  const to = pair ? datePart(pair.to.value) : ''
  const value = datePart(el.value)
  const today = todayIso()
  // The limits of the field the next click sets.
  const target = pair ? (open.phase === 'end' ? pair.to : pair.from) : el
  const min = datePart(target.min || '')
  const max = datePart(target.max || '')
  const dayMarks = marks.key === viewKey ? marks.days : {}
  const hasMarks = !!marksKey && !!dateMarksLoader(marksKey)

  const move = (by: number) => setOpen((o) => {
    if (!o) return o
    const d = new Date(o.year, o.month + by, 1)
    return { ...o, year: d.getFullYear(), month: d.getMonth() }
  })

  const write = (field: Field, day: string) => {
    ours.current = true
    try { setFieldValue(field, withDay(field, day)) } finally { ours.current = false }
  }

  const pick = (day: string) => {
    if (!pair) { write(el, day); close(); el.focus({ preventScroll: true }); return }
    // The same day twice is a one-day range (reports, time off); a stay's own field limits forbid it.
    if (open.phase === 'start' || (from && day < from)) {
      write(pair.from, day)
      // An end on or before the new start no longer fits: the page may set its own; otherwise it is cleared.
      window.setTimeout(() => {
        if (!pair.to.isConnected) return
        const end = datePart(pair.to.value)
        // A date-and-time field keeps its value (and so its time) until the end is picked.
        if (end && end < day && pair.to.type === 'date') write(pair.to, '')
        setTick((n) => n + 1)
      }, 0)
      setOpen((o) => (o ? { ...o, phase: 'end' } : o))
      return
    }
    write(pair.to, day)
    close()
    pair.to.focus({ preventScroll: true })
  }

  const clear = () => {
    // One field per turn: a page whose change handler copies its whole form would lose the first of two.
    if (pair) { write(pair.to, ''); window.setTimeout(() => { if (pair.from.isConnected) write(pair.from, ''); setTick((n) => n + 1) }, 0); setOpen((o) => (o ? { ...o, phase: 'start' } : o)) }
    else { write(el, ''); close() }
  }

  // Shading: the chosen stay, or start → the day under the mouse while the end is being picked.
  const shadeTo = pair && open.phase === 'end' && hover && from && hover >= from ? hover : to
  const inRange = (day: string) => !!pair && !!from && !!shadeTo && day > from && day < shadeTo
  const nights = pair && from && shadeTo && shadeTo > from ? daysBetween(from, shadeTo) : 0
  const canClear = pair ? !pair.from.required && !pair.to.required : !el.required

  const grid = (year: number, month: number) => {
    const first = (new Date(year, month, 1).getDay() + 6) % 7 // Monday = 0
    const count = new Date(year, month + 1, 0).getDate()
    const cells: (string | null)[] = [...Array(first).fill(null), ...Array.from({ length: count }, (_, i) => iso(year, month, i + 1))]
    while (cells.length % 7) cells.push(null)
    return cells
  }

  const monthView = (offset: number) => {
    const d = new Date(open.year, open.month + offset, 1)
    const y = d.getFullYear(); const m = d.getMonth()
    return (
      <div key={offset} data-testid="date-pop-month" data-month={`${y}-${pad(m + 1)}`} style={{ flex: '1 1 0', minWidth: 0 }}>
        <div style={{ textAlign: 'center', fontWeight: 600, fontSize: 14, padding: '2px 0 6px', textTransform: 'capitalize' }}>{monthFmt.format(d)}</div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2 }}>
          {weekdays.map((w, i) => (
            <div key={i} aria-hidden="true" style={{ textAlign: 'center', fontSize: 11, color: 'rgb(var(--text-secondary))', padding: '2px 0' }}>{w}</div>
          ))}
          {grid(y, m).map((day, i) => {
            if (!day) return <span key={i} />
            const off = (!!min && day < min) || (!!max && day > max)
            const isEnd = pair ? day === from || day === shadeTo : day === value
            const mark = dayMarks[day]
            const label = `${dayFmt.format(new Date(`${day}T12:00:00`))}${mark ? `, ${mark.label}` : ''}`
            return (
              <button key={day} type="button" data-testid={`date-pop-day-${day}`} data-date={day}
                data-selected={isEnd ? 'true' : undefined} data-in-range={inRange(day) ? 'true' : undefined}
                data-mark={mark?.tone} disabled={off} aria-label={label} title={mark?.label}
                aria-pressed={isEnd}
                onClick={() => pick(day)}
                onMouseEnter={() => setHover(day)} onMouseLeave={() => setHover((h) => (h === day ? null : h))}
                style={{
                  position: 'relative', height: 36, minWidth: 0, padding: 0, borderRadius: 6, cursor: off ? 'default' : 'pointer',
                  border: day === today ? '1px solid rgb(var(--brand))' : '1px solid transparent',
                  background: isEnd ? 'rgb(var(--brand))' : inRange(day) ? 'rgb(var(--brand) / 0.15)' : 'transparent',
                  color: isEnd ? '#fff' : off ? 'rgb(var(--text-secondary) / 0.5)' : 'rgb(var(--text))',
                  fontSize: 14, fontWeight: isEnd ? 700 : 400, fontVariantNumeric: 'tabular-nums',
                }}>
                {Number(day.slice(8))}
                {mark && !off && (
                  <span aria-hidden="true" style={{
                    position: 'absolute', left: '50%', bottom: 3, width: 6, height: 6, marginLeft: -3, borderRadius: 999,
                    background: isEnd ? '#fff' : mark.tone === 'free' ? 'rgb(var(--success))' : mark.tone === 'low' ? 'rgb(var(--warning))' : 'rgb(var(--text-secondary) / 0.45)',
                  }} />
                )}
              </button>
            )
          })}
        </div>
      </div>
    )
  }

  const thisYear = new Date().getFullYear()
  const yearFrom = Math.min(open.year, min ? Number(min.slice(0, 4)) : thisYear - 100)
  const yearTo = Math.max(open.year, max ? Number(max.slice(0, 4)) : thisYear + 15)
  const years = Array.from({ length: yearTo - yearFrom + 1 }, (_, i) => yearTo - i)
  const navBtn = { background: 'none', border: '1px solid rgb(var(--border))', borderRadius: 6, cursor: 'pointer', width: 36, height: 32, fontSize: 18, lineHeight: 1, color: 'rgb(var(--text))' } as const
  const linkBtn = { background: 'none', border: 'none', cursor: 'pointer', padding: '6px 4px', fontSize: 13, color: 'rgb(var(--brand))', fontWeight: 600 } as const
  const dot = (bg: string) => <span aria-hidden="true" style={{ display: 'inline-block', width: 8, height: 8, borderRadius: 999, background: bg, marginRight: 4 }} />

  return createPortal(
    <>
      {!open.box && <div onClick={close} style={{ position: 'fixed', inset: 0, background: 'rgb(0 0 0 / 0.35)', zIndex: 10000 }} />}
      <div ref={popRef} role="dialog" aria-label={pair ? t('titleRange') : t('title')} data-testid="date-pop" data-phase={pair ? open.phase : undefined}
        // A dialog or menu that closes on an outside click must not see clicks in its own calendar.
        onMouseDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
        style={{
          zIndex: 10001, background: 'rgb(var(--surface))', color: 'rgb(var(--text))', border: '1px solid rgb(var(--border))',
          borderRadius: 10, boxShadow: '0 8px 28px rgb(0 0 0 / 0.22)', padding: 12, boxSizing: 'border-box',
          ...(open.box
            ? { position: 'absolute', top: open.box.top, left: open.box.left, width: months === 2 ? 560 : 290 }
            : { position: 'fixed', top: '50%', left: '50%', transform: 'translate(-50%, -50%)', width: 'min(340px, calc(100vw - 16px))', maxHeight: 'calc(100vh - 16px)', overflowY: 'auto' }),
        }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
          <button type="button" data-testid="date-pop-prev" aria-label={t('prev')} onClick={() => move(-1)} style={navBtn}>‹</button>
          <span data-testid="date-pop-step" style={{ fontSize: 13, color: 'rgb(var(--text-secondary))', textAlign: 'center' }}>
            {pair ? (open.phase === 'start' ? t('pickStart') : t('pickEnd')) : (
              // One date: jump straight to a year (a birth date is many months away from today).
              <select data-testid="date-pop-year" aria-label={t('year')} value={open.year} className="input"
                style={{ padding: '2px 6px', height: 32, width: 'auto' }}
                onChange={(e) => setOpen((o) => (o ? { ...o, year: Number(e.target.value) } : o))}>
                {years.map((y) => <option key={y} value={y}>{y}</option>)}
              </select>
            )}
          </span>
          <button type="button" data-testid="date-pop-next" aria-label={t('next')} onClick={() => move(1)} style={navBtn}>›</button>
        </div>
        <div style={{ display: 'flex', gap: 20 }}>
          {Array.from({ length: months }, (_, i) => monthView(i))}
        </div>
        {hasMarks && (
          <div data-testid="date-pop-legend" style={{ display: 'flex', flexWrap: 'wrap', gap: '2px 12px', fontSize: 12, color: 'rgb(var(--text-secondary))', marginTop: 8 }}>
            <span>{dot('rgb(var(--success))')}{t('legendFree')}</span>
            <span>{dot('rgb(var(--warning))')}{t('legendLow')}</span>
            <span>{dot('rgb(var(--text-secondary) / 0.45)')}{t('legendNone')}</span>
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginTop: 6 }}>
          <span style={{ display: 'flex', gap: 8 }}>
            <button type="button" data-testid="date-pop-today" style={linkBtn}
              onClick={() => { const n = new Date(); setOpen((o) => (o ? { ...o, year: n.getFullYear(), month: n.getMonth() } : o)) }}>{t('today')}</button>
            {canClear && <button type="button" data-testid="date-pop-clear" style={linkBtn} onClick={clear}>{t('clear')}</button>}
          </span>
          <span data-testid="date-pop-nights" style={{ fontSize: 13, color: 'rgb(var(--text-secondary))' }}>{nights > 0 ? t('nights', { n: nights }) : ''}</span>
          <button type="button" data-testid="date-pop-close" style={linkBtn} onClick={close}>{t('close')}</button>
        </div>
      </div>
    </>,
    document.body,
  )
}
