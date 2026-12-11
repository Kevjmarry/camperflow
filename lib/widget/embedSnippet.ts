// The code companies paste into their website to show the booking widget.
// Booking system PR 7: includes a small script that sizes the iframe to the widget's height
// (the widget posts { type: 'camperflow-widget-height', height }, see WidgetAutoHeight).
// The script only listens to messages from the CamperFlow origin and from its own iframe(s),
// so several widgets on one page work and other sites' messages are ignored.

export function widgetEmbedSnippet(origin: string, locale: string, companyId: string): string {
  return [
    '<iframe',
    `  src="${origin}/${locale}/widget/${companyId}"`,
    '  data-camperflow-widget',
    '  width="100%"',
    '  height="600"',
    '  frameborder="0"',
    '  style="border:none;border-radius:8px;"',
    '></iframe>',
    '<script>',
    'window.addEventListener("message", function (e) {',
    `  if (e.origin !== "${origin}" || !e.data || e.data.type !== "camperflow-widget-height") return;`,
    '  document.querySelectorAll("iframe[data-camperflow-widget]").forEach(function (f) {',
    '    if (f.contentWindow === e.source) f.style.height = e.data.height + "px";',
    '  });',
    '});',
    '</script>',
  ].join('\n')
}

// ── Embed options (widget embed options PR) ──────────────────────────────────
// One loader script (public/widget.js) shows the widget inline, as a popup button, a side tab or
// a floating button, with per-embed vehicles, language, colour and header. The direct link opens
// the same widget as a full page (for emails, social media or a plain link on a website).

export type WidgetMode = 'inline' | 'popup' | 'tab' | 'floating'

export interface WidgetEmbedOptions {
  companyId: string
  locale: string
  mode: WidgetMode
  vehicleIds?: string[]      // empty = the company's widget vehicles
  color?: string | null      // 6-digit hex; null = company brand colour
  hideHeader?: boolean
  label?: string             // button / tab text (not for inline)
  position?: 'right' | 'left' // tab and floating
  analytics?: WidgetAnalyticsMode // forward booking steps to the page's Tag Manager / gtag
  adsConversion?: string      // AW-XXXX/label, sent on request_sent
}

export type WidgetAnalyticsMode = 'none' | 'datalayer' | 'gtag'

/** Google Ads conversion "send to" value, e.g. AW-123456789/AbC-dEf_1 (same check as widget.js). */
export const ADS_CONVERSION_RE = /^AW-\d{4,20}\/[A-Za-z0-9_-]{1,100}$/

const escAttr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
const hex = (c: string | null | undefined) => (c && /^#?[0-9a-f]{6}$/i.test(c) ? `#${c.replace(/^#/, '').toLowerCase()}` : null)

/** The widget's own address with the per-embed settings (also what the loader puts in its iframe). */
export function widgetDirectLink(origin: string, o: Pick<WidgetEmbedOptions, 'companyId' | 'locale' | 'vehicleIds' | 'color' | 'hideHeader'> & { dates?: { from: string; to: string } | null }): string {
  const params: string[] = []
  if (o.vehicleIds?.length) params.push(`vehicles=${o.vehicleIds.join(',')}`)
  const c = hex(o.color)
  if (c) params.push(`color=${c.slice(1)}`)
  if (o.hideHeader) params.push('header=0')
  // Preselected dates (checked by the caller with parseDatePreselect, and again by the widget).
  if (o.dates) params.push(`from=${o.dates.from}`, `to=${o.dates.to}`)
  return `${origin.replace(/\/$/, '')}/${o.locale}/widget/${o.companyId}${params.length ? `?${params.join('&')}` : ''}`
}

/** The one-line loader code for a website. */
export function widgetLoaderSnippet(origin: string, o: WidgetEmbedOptions): string {
  const attrs: [string, string][] = [['data-company', o.companyId]]
  if (o.mode !== 'inline') attrs.push(['data-mode', o.mode])
  attrs.push(['data-lang', o.locale])
  if (o.vehicleIds?.length) attrs.push(['data-vehicles', o.vehicleIds.join(',')])
  const c = hex(o.color)
  if (c) attrs.push(['data-color', c])
  if (o.hideHeader) attrs.push(['data-header', '0'])
  if (o.mode !== 'inline' && o.label?.trim()) attrs.push(['data-label', o.label.trim().slice(0, 60)])
  if ((o.mode === 'tab' || o.mode === 'floating') && o.position === 'left') attrs.push(['data-position', 'left'])
  if (o.analytics === 'datalayer' || o.analytics === 'gtag') attrs.push(['data-analytics', o.analytics])
  const ads = o.adsConversion?.trim()
  if (ads && ADS_CONVERSION_RE.test(ads)) attrs.push(['data-ads-conversion', ads])
  return `<script src="${origin.replace(/\/$/, '')}/widget.js" ${attrs.map(([k, v]) => `${k}="${escAttr(v)}"`).join(' ')} async></script>`
}

/**
 * Google Analytics forwarding for the widget's booking-step events (lib/widget/events.ts).
 * Only messages from the CamperFlow origin are used; the events carry no guest personal data.
 */
export function widgetAnalyticsSnippet(origin: string): string {
  const o = origin.replace(/\/$/, '')
  return [
    '<script>',
    'window.addEventListener("message", function (e) {',
    `  if (e.origin !== "${o}" || !e.data || e.data.type !== "camperflow-widget-event") return;`,
    '  if (typeof window.gtag !== "function") return;',
    '  window.gtag("event", "camperflow_" + e.data.event, {',
    '    vehicle_id: e.data.vehicleId || undefined,',
    '    nights: e.data.nights || undefined',
    '  });',
    '});',
    '</script>',
  ].join('\n')
}
