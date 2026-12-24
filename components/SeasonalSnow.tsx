'use client'

import { useEffect, useSyncExternalStore } from 'react'

// Seasonal snow (Kevin 2026-12-23): a calm falling-snow layer from 21 December 00:00 to the end of
// 3 January, every year, in Bratislava time. Checked in the browser at runtime, so cached pages
// can't leave it stuck on or off. Outside the dates nothing is created (no canvas, loop or listeners).
// ?snow=on / ?snow=off force it for one page view; reduced motion always wins.
// Not inside the booking widget: it sits in other websites, which decide for themselves.
// To remove: delete this file and its <SeasonalSnow /> line in app/[locale]/layout.tsx.
// Christmas CF logo (Kevin 2026-12-23), same dates and ?snow switch (not reduced motion: it's still):
// the browser tab icon here, and the install banner icon via useChristmasLogo(). To remove the logo
// only: delete the favicon effect below, the useChristmasLogo use in InstallBanner and public/icons/christmas-*.

const TIME_ZONE = 'Europe/Bratislava'

/** True from 21 Dec 00:00 to 3 Jan 23:59:59 in Bratislava, any year. */
export function snowSeasonActive(now: Date = new Date()): boolean {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: TIME_ZONE, month: 'numeric', day: 'numeric' }).formatToParts(now)
  const month = Number(parts.find((p) => p.type === 'month')?.value)
  const day = Number(parts.find((p) => p.type === 'day')?.value)
  return (month === 12 && day >= 21) || (month === 1 && day <= 3)
}

/** Christmas logo on? ?snow=on / ?snow=off win, otherwise the season. Browser only. */
export function christmasLogoOn(): boolean {
  const param = new URLSearchParams(window.location.search).get('snow')
  if (param === 'on') return true
  if (param === 'off') return false
  return snowSeasonActive()
}

// Re-checked once a minute so an open tab picks up the start / end of the season.
function subscribeMinute(onChange: () => void): () => void {
  const id = window.setInterval(onChange, 60_000)
  return () => window.clearInterval(id)
}

/** True while the Christmas CF logo should show (false on the server). */
export function useChristmasLogo(): boolean {
  return useSyncExternalStore(subscribeMinute, christmasLogoOn, () => false)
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
    // About 30 frames a second is plenty for slow snow and halves the work.
    if (now - last < 30) { raf = requestAnimationFrame(tick); return }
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
  const christmasLogo = useChristmasLogo()
  // Browser tab icon: the Christmas CF logo during the season (added last, so browsers use it).
  useEffect(() => {
    if (!christmasLogo) return
    const link = document.createElement('link')
    link.rel = 'icon'
    link.type = 'image/png'
    link.href = '/icons/christmas-favicon-48.png'
    link.setAttribute('data-seasonal', 'favicon')
    document.head.appendChild(link)
    return () => link.remove()
  }, [christmasLogo])

  useEffect(() => {
    if (window.location.pathname.includes('/widget/')) return
    const param = new URLSearchParams(window.location.search).get('snow')
    if (param === 'off') return
    // Speed (Kevin 2026-12-24): staff pages don't snow (a full-screen redraw made the app laggy on
    // slower computers); ?snow=on still shows it there. Public and guest pages keep it.
    if (param !== 'on' && window.location.pathname.includes('/staff')) return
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
