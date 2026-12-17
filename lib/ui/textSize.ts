// Staff text size (A− / A+): three steps, saved on this device only.
// The whole staff app is scaled with CSS zoom on <body>, because most sizes are written in px.
// html[data-cf-staff] marks the staff app; on wide screens (1440 px+) with nothing chosen, app/globals.css
// shows it slightly larger (DESKTOP_BASE_ZOOM), since its text is mostly 11-14 px.

export const TEXT_SIZE_KEY = 'cf-text-size'
export const TEXT_SIZE_ZOOM = [1, 1.15, 1.3] as const
export const DESKTOP_BASE_ZOOM = 1.1
export const DESKTOP_BASE_MIN_WIDTH = 1440
export type TextSizeLevel = 0 | 1 | 2

export function clampTextSize(v: unknown): TextSizeLevel {
  const n = Number(v)
  return n === 1 || n === 2 ? n : 0
}

export function readTextSize(): TextSizeLevel {
  try { return clampTextSize(localStorage.getItem(TEXT_SIZE_KEY)) } catch { return 0 }
}

/** null = leaving the staff app (guest pages are never scaled). */
export function applyTextSize(level: TextSizeLevel | null) {
  const el = document.documentElement
  if (level === null) delete el.dataset.cfStaff
  else el.dataset.cfStaff = '1'
  if (!level) {
    delete el.dataset.cfText
    el.style.removeProperty('--cf-zoom')
    return
  }
  el.dataset.cfText = String(level)
  el.style.setProperty('--cf-zoom', String(TEXT_SIZE_ZOOM[level]))
}

export function saveTextSize(level: TextSizeLevel) {
  try {
    if (level) localStorage.setItem(TEXT_SIZE_KEY, String(level))
    else localStorage.removeItem(TEXT_SIZE_KEY)
  } catch { /* private mode: still applies for this visit */ }
  applyTextSize(level)
  window.dispatchEvent(new Event('cf-text-size'))
}

// Runs before the first paint (inline in the staff layout), so the page doesn't jump.
export const TEXT_SIZE_BOOT = `try{document.documentElement.dataset.cfStaff='1';var l=localStorage.getItem('${TEXT_SIZE_KEY}');var z={1:${TEXT_SIZE_ZOOM[1]},2:${TEXT_SIZE_ZOOM[2]}}[l];if(z){var d=document.documentElement;d.dataset.cfText=l;d.style.setProperty('--cf-zoom',z)}}catch(e){}`

/**
 * Screen pixels per CSS pixel of a fixed element in the staff app (1 at normal size). Browsers differ
 * in whether getBoundingClientRect() includes the zoom, so this is measured, not taken from the zoom:
 * divide a measured rectangle by it to place a position: fixed element over it.
 */
export function screenPxPerCssPx(): number {
  if (typeof document === 'undefined' || !document.documentElement.dataset.cfStaff) return 1
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;left:100px;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none'
  document.body.appendChild(probe)
  const left = probe.getBoundingClientRect().left
  probe.remove()
  return left > 0 ? left / 100 : 1
}
