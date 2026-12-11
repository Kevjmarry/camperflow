// Where a widget request comes from (widget analytics step 2, migration 158).
// The company's website passes ad-click ids and utm values to the widget only after its visitor
// gave marketing consent: as cf_-prefixed URL parameters (widget.js or the site's own iframe code)
// or a { type: 'camperflow-attribution', attribution } message from the parent page. The widget
// keeps them in memory (no cookies, no storage) and sends them with the booking request. The
// database keeps them only when the company switched source tracking on.

export const CLICK_ID_KEYS = ['gclid', 'gbraid', 'wbraid', 'fbclid'] as const
export const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const
export const ATTRIBUTION_KEYS = [...CLICK_ID_KEYS, ...UTM_KEYS] as const
export type AttributionKey = (typeof ATTRIBUTION_KEYS)[number]
export type Attribution = Partial<Record<AttributionKey, string>>

export const ATTRIBUTION_MESSAGE = 'camperflow-attribution'

const CLICK_RE = /^[A-Za-z0-9._~+/=-]{1,200}$/
const BAD_TEXT = /[<>"\u0000-\u001f\u007f]/

/** Only known keys with safe values (same checks as set_request_attribution). */
export function cleanAttribution(input: unknown): Attribution {
  const out: Attribution = {}
  if (!input || typeof input !== 'object') return out
  for (const k of ATTRIBUTION_KEYS) {
    const raw = (input as Record<string, unknown>)[k]
    if (typeof raw !== 'string') continue
    const v = raw.trim()
    if ((CLICK_ID_KEYS as readonly string[]).includes(k)) { if (CLICK_RE.test(v)) out[k] = v }
    else if (v.length >= 1 && v.length <= 150 && !BAD_TEXT.test(v)) out[k] = v
  }
  return out
}

/** cf_gclid=…&cf_utm_source=… from the widget's own address. Plain gclid/utm_* are ignored. */
export function attributionFromSearch(search: string): Attribution {
  const p = new URLSearchParams(search)
  const raw: Record<string, string> = {}
  for (const k of ATTRIBUTION_KEYS) { const v = p.get(`cf_${k}`); if (v) raw[k] = v }
  return cleanAttribution(raw)
}

// In-memory store for this widget page (the request form reads it when sending).
let current: Attribution = {}
export function setAttribution(a: Attribution): void { if (Object.keys(a).length) current = { ...current, ...a } }
export function getAttribution(): Attribution { return { ...current } }

/** "Google Ads" / "Meta" / the utm source, plus the campaign, for staff. Null when unknown. */
export function sourceLabel(a: unknown): { channel: string; campaign: string | null; medium: string | null } | null {
  const c = cleanAttribution(a)
  const campaign = c.utm_campaign ?? null
  const medium = c.utm_medium ?? null
  if (c.gclid || c.gbraid || c.wbraid) return { channel: 'Google Ads', campaign, medium }
  if (c.fbclid) return { channel: 'Meta (Facebook / Instagram)', campaign, medium }
  if (c.utm_source) return { channel: c.utm_source, campaign, medium }
  return campaign ? { channel: '—', campaign, medium } : null
}
