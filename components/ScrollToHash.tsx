'use client'

import { useEffect } from 'react'

// Scrolls to the section named in the URL (#section) once it exists. Staff pages load their data
// after the first render, so the browser's own jump to the anchor usually finds nothing yet.
// Settings search (2026-12-23): also on a later #change on the same page, and a section reached
// from the search flashes for 2 s (the search sets sessionStorage 'cf:flash' to its id).
export default function ScrollToHash() {
  useEffect(() => {
    let timer = 0
    const go = () => {
      window.clearInterval(timer)
      const id = decodeURIComponent(window.location.hash.slice(1))
      if (!id || !/^[\w-]{1,60}$/.test(id)) return
      let flash = false
      try { flash = sessionStorage.getItem('cf:flash') === id; if (flash) sessionStorage.removeItem('cf:flash') } catch { /* private mode */ }
      let tries = 0
      timer = window.setInterval(() => {
        const el = document.getElementById(id)
        // Wait until it is shown too (a page may first switch to the tab that holds it).
        if (el && el.getClientRects().length > 0) {
          window.clearInterval(timer)
          el.scrollIntoView({ block: 'start' })
          if (flash) {
            if (el instanceof HTMLDetailsElement && !el.open) el.open = true
            el.setAttribute('data-search-flash', 'true')
            window.setTimeout(() => el.removeAttribute('data-search-flash'), 2000)
          }
        }
        else if (++tries > 40) window.clearInterval(timer) // give up after ~6 s
      }, 150)
    }
    go()
    window.addEventListener('hashchange', go)
    return () => { window.clearInterval(timer); window.removeEventListener('hashchange', go) }
  }, [])
  return null
}
