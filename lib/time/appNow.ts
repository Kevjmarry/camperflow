// The app's "now" in the browser (Kevin 2026-12-28, demo audit): the demo companies are frozen on
// company_settings.demo_frozen_date (get_company_now, migration 063), and the server pages already use
// it (lib/helpers/demoDate.ts). Browser code that counts days ("211d ago", "Expired", "Past the due
// date") used the real clock, so the demo showed today's date. ThemeContext sets the frozen time once
// the company is known; it is kept in localStorage so the next page load has it before anything renders.
// For every real company it is null and this is just the real clock.

const KEY = 'cf-company-now'
let frozenMs: number | null = null
let loaded = false

function load() {
  if (loaded) return
  loaded = true
  try {
    const v = typeof window !== 'undefined' ? window.localStorage.getItem(KEY) : null
    const ms = v ? Date.parse(v) : NaN
    frozenMs = Number.isNaN(ms) ? null : ms
  } catch { /* private mode: real clock */ }
}

/** Set by ThemeContext: the frozen demo time (ISO), or null for a real company. */
export function setCompanyFrozenNow(iso: string | null) {
  loaded = true
  const ms = iso ? Date.parse(iso) : NaN
  frozenMs = Number.isNaN(ms) ? null : ms
  try {
    if (frozenMs == null) window.localStorage.removeItem(KEY)
    else window.localStorage.setItem(KEY, new Date(frozenMs).toISOString())
  } catch { /* ignore */ }
}

/** Milliseconds now, on the company's clock. */
export function appNowMs(): number {
  load()
  return frozenMs ?? Date.now()
}

/** A fresh Date on the company's clock. */
export function appNow(): Date {
  return new Date(appNowMs())
}
