'use client'

import { useEffect } from 'react'

// Seasonal snow (Kevin 2026-12-23): a calm falling-snow layer from 21 December 00:00 to the end of
// 3 January, every year, in Bratislava time. Checked in the browser at runtime, so cached pages
// can't leave it stuck on or off. Outside the dates nothing is created (no canvas, loop or listeners).
// ?snow=on / ?snow=off force it for one page view; reduced motion always wins.
// Not inside the booking widget: it sits in other websites, which decide for themselves.
// To remove: delete this file and its <SeasonalSnow /> line in app/[locale]/layout.tsx.

const TIME_ZONE = 'Europe/Bratislava'

/** True from 21 Dec 00:00 to 3 Jan 23:59:59 in Bratislava, any year. */
export function snowSeasonActive(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, month: 'numeric', day: 'numeric' }).formatToParts(now)
  const month = Number(parts.find((p) => p.type === 'month')?.value)
  const day = Number(parts.find((p) => p.type === 'day')?.value)
  return (month === 12 && day >= 21) || (month === 1 && day <= 3)
}

interface Flake { x: number; y: number; r: number; speed: number; drift: number; phase: number; alpha: number }

function startSnow(): () => void {
  const canvas = document.createElement('canvas')
  canvas.setAttribute('aria-hidden', 'true')
  canvas.setAttribute('data-testid', 'seasonal-snow')
  // Fixed and full screen, behind the content (z-index -1 paints above the page background).
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:-1;'
  document.body.appendChild(canvas)
  const ctx = canvas.getContext('2d')
  if (!ctx) { canvas.remove(); return () => {} }

  let w = 0, h = 0, dpr = 1
  let flakes: Flake[] = []
  const make = (y?: number): Flake => ({
    x: Math.random() * w,
    y: y ?? Math.random() * h,
    r: 1 + Math.random() * 2.2,
    speed: 0.25 + Math.random() * 0.6,
    drift: 0.2 + Math.random() * 0.5,
    phase: Math.random() * Math.PI * 2,
    alpha: 0.35 + Math.random() * 0.4,
  })
  const resize = () => {
    dpr = Math.min(window.devicePixelRatio || 1, 2)
    w = window.innerWidth
    h = window.innerHeight
    canvas.width = Math.round(w * dpr)
    canvas.height = Math.round(h * dpr)
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const target = w < 640 ? 35 : 80
    if (flakes.length > target) flakes = flakes.slice(0, target)
    while (flakes.length < target) flakes.push(make())
  }
  resize()

  let raf = 0
  let last = performance.now()
  let checked = last
  const tick = (now: number) => {
    const dt = Math.min(50, now - last) / 16.7 // frames at 60 fps; capped after a pause
    last = now
    // Page left open past 3 January: switch off by itself (unless forced on).
    if (now - checked > 60_000) {
      checked = now
      if (!forced && !snowSeasonActive()) { stop(); return }
    }
    ctx.clearRect(0, 0, w, h)
    for (const f of flakes) {
      f.y += f.speed * dt
      f.phase += 0.01 * dt
      f.x += Math.sin(f.phase) * f.drift * 0.5 * dt
      if (f.y - f.r > h) Object.assign(f, make(-f.r * 2))
      if (f.x < -5) f.x = w + 5
      else if (f.x > w + 5) f.x = -5
      // Soft slate halo, white core: visible on light and dark backgrounds, never solid.
      ctx.beginPath()
      ctx.arc(f.x, f.y, f.r + 0.8, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(100, 116, 139, ${f.alpha * 0.35})`
      ctx.fill()
      ctx.beginPath()
      ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2)
      ctx.fillStyle = `rgba(255, 255, 255, ${f.alpha})`
      ctx.fill()
    }
    raf = requestAnimationFrame(tick)
  }
  const onVisibility = () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0 }
    else if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick) }
  }
  let resizeTimer = 0
  const onResize = () => { window.clearTimeout(resizeTimer); resizeTimer = window.setTimeout(resize, 150) }
  window.addEventListener('resize', onResize)
  document.addEventListener('visibilitychange', onVisibility)
  if (!document.hidden) raf = requestAnimationFrame(tick)

  let stopped = false
  const forced = new URLSearchParams(window.location.search).get('snow') === 'on'
  function stop() {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(raf)
    window.clearTimeout(resizeTimer)
    window.removeEventListener('resize', onResize)
    document.removeEventListener('visibilitychange', onVisibility)
    canvas.remove()
  }
  return stop
}

export default function SeasonalSnow() {
  useEffect(() => {
    if (window.location.pathname.includes('/widget/')) return
    const param = new URLSearchParams(window.location.search).get('snow')
    if (param === 'off') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    if (param !== 'on' && !snowSeasonActive()) return
    // After the main content: start once the page has loaded and the browser is idle.
    let stop: (() => void) | null = null
    let idle = 0
    const begin = () => { stop = startSnow() }
    const schedule = () => {
      const ric = (window as Window & { requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number }).requestIdleCallback
      idle = ric ? ric(begin, { timeout: 2000 }) : window.setTimeout(begin, 300)
    }
    if (document.readyState === 'complete') schedule()
    else window.addEventListener('load', schedule, { once: true })
    return () => {
      window.removeEventListener('load', schedule)
      const cic = (window as Window & { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
      if (cic) cic(idle); else window.clearTimeout(idle)
      stop?.()
    }
  }, [])
  return null
}
