'use client'

import { useEffect } from 'react'

// Scrolls to the section named in the URL (#section) once it exists. Staff pages load their data
// after the first render, so the browser's own jump to the anchor usually finds nothing yet.
export default function ScrollToHash() {
  useEffect(() => {
    const id = decodeURIComponent(window.location.hash.slice(1))
    if (!id || !/^[\w-]{1,60}$/.test(id)) return
    let tries = 0
    const timer = window.setInterval(() => {
      const el = document.getElementById(id)
      // Wait until it is shown too (a page may first switch to the tab that holds it).
      if (el && el.getClientRects().length > 0) { el.scrollIntoView({ block: 'start' }); window.clearInterval(timer) }
      else if (++tries > 40) window.clearInterval(timer) // give up after ~6 s
    }, 150)
    return () => window.clearInterval(timer)
  }, [])
  return null
}
