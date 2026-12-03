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
    const post = () => {
      const height = Math.ceil(el.getBoundingClientRect().height)
      if (height === last) return
      last = height
      window.parent.postMessage({ type: HEIGHT_MESSAGE, height }, '*')
    }
    const ro = new ResizeObserver(post)
    ro.observe(el)
    post()
    return () => ro.disconnect()
  }, [])

  return <div ref={ref} data-testid="widget-root" style={{ display: 'flow-root' }}>{children}</div>
}
