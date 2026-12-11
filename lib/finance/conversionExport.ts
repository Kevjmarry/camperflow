import type { EarningRow } from './bookingTotal'
import { sourceLabel } from '../widget/attribution'

// Exports for confirmed bookings (widget analytics step 3). No guest name, e-mail or phone ever.
// 1. Google Ads click conversions: Google's offline-conversion file (TimeZone parameter line, one
//    click id per row: GCLID, else GBRAID, else WBRAID), only clicks from the last 90 days.
// 2. Confirmed bookings: one row per booking with value and source, for GA4, Meta or a spreadsheet.

const CLICK_WINDOW_MS = 90 * 86_400_000

/** One CSV cell. Text cells that a spreadsheet would run as a formula get a leading apostrophe. */
export function csvCell(value: unknown, opts: { text?: boolean } = {}): string {
  let s = value === null || value === undefined ? '' : String(value)
  if (opts.text && /^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

const line = (cells: string[]) => cells.join(',')

/** yyyy-MM-dd HH:mm:ss in the company time zone (the format Google's template uses). */
export function localDateTime(iso: string, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
  }).formatToParts(new Date(iso))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '00'
  const hour = get('hour') === '24' ? '00' : get('hour')
  return `${get('year')}-${get('month')}-${get('day')} ${hour}:${get('minute')}:${get('second')}`
}

type ClickKind = 'gclid' | 'gbraid' | 'wbraid'

function googleClick(r: EarningRow): { kind: ClickKind; id: string } | null {
  const a = r.request?.attribution
  if (!a) return null
  for (const kind of ['gclid', 'gbraid', 'wbraid'] as const) if (typeof a[kind] === 'string' && a[kind]) return { kind, id: a[kind] }
  return null
}

/** Rows Google Ads can take: a Google click id, a confirmation time, a value, a click from the last 90 days. */
export function googleAdsRows(rows: EarningRow[], nowIso: string): EarningRow[] {
  const now = Date.parse(nowIso)
  return rows.filter((r) => {
    if (!googleClick(r) || r.amount == null || !r.request?.decidedAt) return false
    return now - Date.parse(r.request.createdAt) <= CLICK_WINDOW_MS
  })
}

export function googleAdsCsv(rows: EarningRow[], o: { conversionName: string; timeZone: string; currency: string; now: string }): string {
  const picked = googleAdsRows(rows, o.now)
  const braid = picked.some((r) => googleClick(r)!.kind !== 'gclid')
  const header = braid
    ? ['Google Click ID', 'GBRAID', 'WBRAID', 'Conversion Name', 'Conversion Time', 'Conversion Value', 'Conversion Currency']
    : ['Google Click ID', 'Conversion Name', 'Conversion Time', 'Conversion Value', 'Conversion Currency']
  const name = o.conversionName.trim() || 'Confirmed booking'
  const out = [`Parameters:TimeZone=${o.timeZone}`, line(header)]
  for (const r of picked) {
    const c = googleClick(r)!
    const ids = braid ? [c.kind === 'gclid' ? c.id : '', c.kind === 'gbraid' ? c.id : '', c.kind === 'wbraid' ? c.id : ''] : [c.id]
    out.push(line([
      ...ids.map((v) => csvCell(v)),
      csvCell(name, { text: true }),
      csvCell(localDateTime(r.request!.decidedAt!, o.timeZone)),
      csvCell(r.amount!.toFixed(2)),
      csvCell(o.currency),
    ]))
  }
  return out.join('\r\n') + '\r\n'
}

export function bookingsCsv(rows: EarningRow[], o: { vehicles: { id: string; name: string }[]; currency: string; timeZone: string }): string {
  const names = new Map(o.vehicles.map((v) => [v.id, v.name]))
  const header = ['booking_number', 'confirmed_at', 'pickup_date', 'return_date', 'van', 'nights', 'value', 'currency', 'value_source',
    'channel', 'utm_source', 'utm_medium', 'utm_campaign', 'click_id_type', 'click_id']
  const out = [line(header)]
  for (const r of rows) {
    const a = r.request?.attribution ?? null
    const src = sourceLabel(a)
    const click = (['gclid', 'gbraid', 'wbraid', 'fbclid'] as const).find((k) => a && typeof a[k] === 'string' && a[k])
    out.push(line([
      csvCell(r.bookingNumber, { text: true }),
      csvCell(r.request?.decidedAt ? localDateTime(r.request.decidedAt, o.timeZone) : ''),
      csvCell(r.pickupDate),
      csvCell(r.returnDate),
      csvCell(r.vehicleId ? names.get(r.vehicleId) ?? '' : '', { text: true }),
      csvCell(r.nights),
      csvCell(r.amount == null ? '' : r.amount.toFixed(2)),
      csvCell(r.amount == null ? '' : o.currency),
      csvCell(r.source),
      csvCell(src?.channel ?? '', { text: true }),
      csvCell(a?.utm_source ?? '', { text: true }),
      csvCell(a?.utm_medium ?? '', { text: true }),
      csvCell(a?.utm_campaign ?? '', { text: true }),
      csvCell(click ?? ''),
      csvCell(click ? a![click] : ''),
    ]))
  }
  return out.join('\r\n') + '\r\n'
}
