// Booking-step events for the page that embeds the widget (e.g. to forward to Google Analytics).
// Sent next to the height message, to the parent window only. Never carries guest personal data
// (no name, e-mail or phone): only the step, the vehicle and the dates.
//   { type: 'camperflow-widget-event', event, vehicleId?, from?, to?, nights?, value?, currency? }
// value + currency (quoted total) only on request_sent, and only when the company shows prices.
// search_done (search embed, 176) carries from, to and results (number of free vans).

export const WIDGET_EVENT_MESSAGE = 'camperflow-widget-event'

export type WidgetEventName = 'widget_opened' | 'dates_selected' | 'request_sent' | 'enquiry_sent' | 'search_done'

export interface WidgetEventData {
  vehicleId?: string
  from?: string
  to?: string
  value?: number | null
  currency?: string | null
  /** search_done (176): how many vans are free for the searched dates. */
  results?: number
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export function nightsBetween(from: string, to: string): number | null {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return null
  const n = Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000)
  return Number.isFinite(n) && n > 0 ? n : null
}

export function postWidgetEvent(event: WidgetEventName, data: WidgetEventData = {}): void {
  if (typeof window === 'undefined' || window.parent === window) return
  const msg: Record<string, unknown> = { type: WIDGET_EVENT_MESSAGE, event }
  if (data.vehicleId) msg.vehicleId = data.vehicleId
  if (data.from) msg.from = data.from
  if (data.to) msg.to = data.to
  if (data.from && data.to) {
    const n = nightsBetween(data.from, data.to)
    if (n) msg.nights = n
  }
  if (typeof data.results === 'number' && Number.isInteger(data.results) && data.results >= 0) msg.results = data.results
  if (typeof data.value === 'number' && Number.isFinite(data.value) && data.value >= 0 && data.currency && /^[A-Z]{3}$/.test(data.currency)) {
    msg.value = Math.round(data.value * 100) / 100
    msg.currency = data.currency
  }
  try { window.parent.postMessage(msg, '*') } catch { /* parent gone: nothing to tell */ }
}

/**
 * ?from=YYYY-MM-DD&to=YYYY-MM-DD preselection. Ignored (null) unless both are real dates,
 * from is not in the past (one day of slack for time zones), to is after from, and from is at
 * most two years ahead.
 */
export function parseDatePreselect(fromRaw: string, toRaw: string, now = new Date()): { from: string; to: string } | null {
  if (!DATE_RE.test(fromRaw) || !DATE_RE.test(toRaw)) return null
  const real = (s: string) => {
    const d = new Date(`${s}T00:00:00Z`)
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s
  }
  if (!real(fromRaw) || !real(toRaw)) return null
  const day = 86_400_000
  const todayUtc = Date.parse(`${now.toISOString().slice(0, 10)}T00:00:00Z`)
  const from = Date.parse(`${fromRaw}T00:00:00Z`)
  const to = Date.parse(`${toRaw}T00:00:00Z`)
  if (from < todayUtc - day) return null
  if (to <= from) return null
  if (from > todayUtc + 731 * day) return null
  return { from: fromRaw, to: toRaw }
}
