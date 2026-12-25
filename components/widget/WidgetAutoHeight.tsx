'use client'

import { useEffect, useRef, type ReactNode } from 'react'

// Booking system PR 7: tells the company's website how tall the widget is, so the embed
// script (Add-ons → Availability widget) can size the iframe — no inner scrollbar, no gap.
// Message: { type: 'camperflow-widget-height', height } to the parent window only.

export const HEIGHT_MESSAGE = 'camperflow-widget-height'

export default function WidgetAutoHeight({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el || window.parent === window) return
    let last = 0
    // EpicVans 2026-12-25: the height was the widget box alone, so anything above it (page margin)
    // left the frame a little short and an inner scrollbar showed. Now: from the top of the page to
    // the bottom of the widget plus the page's bottom margin/padding.
    const post = () => {
      const body = getComputedStyle(document.body)
      const height = Math.ceil(el.getBoundingClientRect().bottom + window.scrollY
        + (parseFloat(body.marginBottom) || 0) + (parseFloat(body.paddingBottom) || 0))
      if (height === last) return
      last = height
      window.parent.postMessage({ type: HEIGHT_MESSAGE, height }, '*')
    }
    const ro = new ResizeObserver(post)
    ro.observe(el)
    ro.observe(document.body)
    // Photos that finish loading later change the height too.
    const onLoad = () => post()
    document.addEventListener('load', onLoad, true)
    post()
    return () => { ro.disconnect(); document.removeEventListener('load', onLoad, true) }
  }, [])

  return <div ref={ref} data-testid="widget-root" style={{ display: 'flow-root' }}>{children}</div>
}
