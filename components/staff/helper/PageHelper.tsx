'use client'

// Page helper overlay (migration 186, Kevin 2026-12-14): a red bouncing arrow points at one part
// of the page at a time, with a short tip; "Explain more" shows the longer text. Next / Skip this
// page / Turn helper off. Starts by itself on a page whose tour this person hasn't seen (helper on),
// or from "Show tips for this page" in the ? menu (even with the helper off). Stops whose element
// isn't on screen are skipped. Phones: the tip sits at the bottom, above the bottom bar.
// Automated browsers don't start tours by themselves (other e2e tests would be covered), unless
// localStorage 'cf:helper-e2e' is '1' (the helper's own test).

import { useCallback, useEffect, useRef, useState } from 'react'
import { usePathname } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { tourFor, shouldAutoStart, type TourStop } from '@/lib/helper/tours'
import { helperActions, loadHelper, useHelper } from '@/lib/helper/store'
import { screenPxPerCssPx } from '@/lib/ui/textSize'

const RED = '#e11d48'
type Box = { top: number; left: number; width: number; height: number }

function visibleEl(selector: string): HTMLElement | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
    const r = el.getBoundingClientRect()
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el
  }
  return null
}

function automated(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.webdriver === true && localStorage.getItem('cf:helper-e2e') !== '1'
  } catch { return true }
}

export default function PageHelper() {
  const t = useTranslations('helper')
  const pathname = usePathname()
  const h = useHelper()
  const tour = tourFor(pathname)
  const [stops, setStops] = useState<TourStop[]>([])
  const [box, setBox] = useState<Box | null>(null)
  const [more, setMore] = useState(false)
  const [phone, setPhone] = useState(false)

  useEffect(() => { void loadHelper() }, [])

  // A different page ends a tour that is still open (it counts as seen only when finished or skipped).
  const runTour = h.run?.tour ?? null
  useEffect(() => {
    if (runTour && runTour !== tour?.id) helperActions.stop()
  }, [runTour, tour?.id])

  // Start by itself once the page has drawn its stops; once per page visit. Parts that load one by
  // one (Reports, a booking): wait until all are there, or 3 seconds after the first one appeared.
  const tried = useRef<string | null>(null)
  useEffect(() => { tried.current = null }, [pathname])
  useEffect(() => {
    if (!tour || h.run || tried.current === tour.id || !shouldAutoStart(h, tour) || automated()) return
    let tries = 0
    let seenAt = -1
    const timer = window.setInterval(() => {
      tries++
      const shown = tour.stops.filter((s) => visibleEl(s.target)).length
      if (shown > 0 && seenAt < 0) seenAt = tries
      if (shown === tour.stops.length || (shown > 0 && tries - seenAt >= 12)) {
        window.clearInterval(timer); tried.current = tour.id; helperActions.start(tour.id, false)
      } else if (tries > 60) window.clearInterval(timer)
    }, 250)
    return () => window.clearInterval(timer)
  }, [tour, h])

  // The stops present on this page right now (computed when a tour starts).
  const running = !!(h.run && tour && h.run.tour === tour.id)
  useEffect(() => {
    if (!running || !tour) return
    Promise.resolve().then(() => setStops(tour.stops.filter((s) => visibleEl(s.target))))
  }, [running, tour])

  const step = h.run?.step ?? 0
  const stop = running ? stops[step] : undefined

  const place = useCallback(() => {
    if (!stop) { setBox(null); return }
    const el = visibleEl(stop.target)
    if (!el) { setBox(null); return }
    const r = el.getBoundingClientRect()
    const k = screenPxPerCssPx() // larger text size (A+): place the fixed arrow in CSS pixels
    setBox({ top: r.top / k, left: r.left / k, width: r.width / k, height: r.height / k })
    setPhone(window.innerWidth < 768)
  }, [stop])

  useEffect(() => {
    if (!stop) return
    visibleEl(stop.target)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    Promise.resolve().then(() => setMore(false))
    let frame = 0
    const onMove = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place) }
    const timer = window.setInterval(onMove, 400) // the page can still move while it loads
    window.addEventListener('scroll', onMove, true)
    window.addEventListener('resize', onMove)
    onMove()
    return () => { cancelAnimationFrame(frame); window.clearInterval(timer); window.removeEventListener('scroll', onMove, true); window.removeEventListener('resize', onMove) }
  }, [stop, place])

  // Esc closes the tour like "Skip this page".
  useEffect(() => {
    if (!running) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') void helperActions.finish() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [running])

  // Nothing to point at: close quietly (the tour isn't marked seen, so it can start another time).
  useEffect(() => {
    if (running && tour && stops.length === 0) {
      const timer = window.setTimeout(() => { if (!tour.stops.some((s) => visibleEl(s.target))) helperActions.stop() }, 1500)
      return () => window.clearTimeout(timer)
    }
  }, [running, tour, stops.length])

  if (!running || !tour || !stop || !box) return null

  const last = step >= stops.length - 1
  const below = box.top < 140 // near the top: arrow under the element, pointing up
  const vw = typeof window !== 'undefined' ? window.innerWidth / screenPxPerCssPx() : 400 // in CSS pixels
  const vh = typeof window !== 'undefined' ? window.innerHeight / screenPxPerCssPx() : 700
  const arrowX = Math.min(Math.max(box.left + box.width / 2 - 18, 8), vw - 44)
  const arrowY = below ? box.top + box.height + 6 : box.top - 52
  const bubbleW = Math.min(340, vw - 24)
  const bubbleLeft = Math.min(Math.max(box.left, 12), vw - bubbleW - 12)
  const bubbleTop = below ? box.top + box.height + 56 : Math.max(box.top - 52 - 8, 8)

  const btn: React.CSSProperties = { fontSize: 13, padding: '6px 12px', minHeight: 36 }
  return (
    <div data-testid="helper" data-tour={tour.id} data-step={step} data-stop={stop.key} aria-live="polite">
      <style>{`
        @keyframes cf-helper-bounce { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(${below ? '' : '-'}10px) } }
        .cf-helper-arrow { animation: cf-helper-bounce 0.9s ease-in-out infinite; }
        @media (prefers-reduced-motion: reduce) { .cf-helper-arrow { animation: none; } }
      `}</style>
      {/* Red ring round the part of the page being explained; clicks go through. */}
      <div aria-hidden data-testid="helper-ring" style={{
        position: 'fixed', top: box.top - 4, left: box.left - 4, width: box.width + 8, height: box.height + 8,
        border: `3px solid ${RED}`, borderRadius: 10, pointerEvents: 'none', zIndex: 9998, boxShadow: '0 0 0 4px rgb(225 29 72 / 0.15)',
      }} />
      <svg aria-hidden data-testid="helper-arrow" className="cf-helper-arrow" width="36" height="46" viewBox="0 0 36 46"
        style={{ position: 'fixed', top: arrowY, left: arrowX, zIndex: 9999, pointerEvents: 'none', filter: 'drop-shadow(0 2px 2px rgb(0 0 0 / 0.25))' }}>
        <g style={{ transform: below ? 'rotate(180deg)' : undefined, transformOrigin: '18px 23px' }}>
          <path d="M12 2 h12 v24 h10 L18 44 L2 26 h10 z" fill={RED} stroke="white" strokeWidth="2" strokeLinejoin="round" />
        </g>
      </svg>
      <div role="dialog" aria-label={t('title')} data-testid="helper-bubble"
        style={{
          position: 'fixed', zIndex: 10000, background: 'rgb(var(--surface))', color: 'rgb(var(--text))',
          border: `2px solid ${RED}`, borderRadius: 12, padding: 'var(--space-3)', boxShadow: '0 8px 24px rgb(0 0 0 / 0.18)',
          display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14,
          ...(phone
            ? { left: 12, right: 12, bottom: 'calc(76px + env(safe-area-inset-bottom, 0px))' }
            : { left: bubbleLeft, width: bubbleW, ...(below ? { top: Math.min(bubbleTop, vh - 220) } : { bottom: Math.max(vh - bubbleTop, 8) }) }),
        }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
          <strong style={{ color: RED }}>{t('title')}</strong>
          <span style={{ fontSize: 12, color: 'rgb(var(--muted))' }} data-testid="helper-count">{t('count', { n: step + 1, total: stops.length })}</span>
        </div>
        <p style={{ margin: 0 }} data-testid="helper-tip">{t(`tours.${tour.id}.${stop.key}.tip`)}</p>
        {more && <p style={{ margin: 0, color: 'rgb(var(--muted))' }} data-testid="helper-more-text">{t(`tours.${tour.id}.${stop.key}.more`)}</p>}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          <button type="button" className="btn btn-primary" style={btn} data-testid="helper-next"
            onClick={() => (last ? void helperActions.finish() : helperActions.go(step + 1))}>
            {last ? t('done') : t('next')}
          </button>
          {!more && (
            <button type="button" className="btn btn-secondary" style={btn} data-testid="helper-more" onClick={() => setMore(true)}>{t('more')}</button>
          )}
          <button type="button" className="btn btn-secondary" style={btn} data-testid="helper-skip" onClick={() => void helperActions.finish()}>{t('skip')}</button>
        </div>
        <button type="button" data-testid="helper-off" onClick={() => void helperActions.setEnabled(false)}
          style={{ alignSelf: 'flex-start', background: 'none', border: 0, padding: 0, cursor: 'pointer', color: 'rgb(var(--muted))', fontSize: 12, textDecoration: 'underline' }}>
          {t('off')}
        </button>
      </div>
    </div>
  )
}
