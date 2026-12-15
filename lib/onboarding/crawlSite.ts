// "Set up from your website": reads a rental company's own public website once, so the existing
// document readers (settings check, "Found in your documents" lists, vans) can use it. Server-only.
// - The home page plus up to 14 of its most useful links on the same site (prices, vans,
//   conditions, FAQ, contact), 5 at a time, all within ~35 s.
// - robots.txt is respected (rules for "*" and for CamperFlow); a blocked home page stops it.
// - Photos stay in the text as "[photo: address | description]" lines, so a van can be matched
//   with its picture (copied into CamperFlow only when the manager ticks the van).
// - Up to 3 PDFs linked on the site (T&Cs, price list) are fetched to be stored as documents.
// Every fetch goes through fetchPublic (public addresses only, size and time limits).

import { checkUrl, fetchPublic, htmlToText, type PageError } from './fetchPage'

export const CRAWL_LIMITS = { maxPages: 15, maxPdfs: 3, pageChars: 8_000, totalChars: 50_000, pdfBytes: 10 * 1024 * 1024, deadlineMs: 35_000, photosPerPage: 30 }

export type CrawlError = PageError | 'robots_blocked'
export interface CrawlResult {
  host: string
  lang: string | null
  text: string
  pages: { url: string; ok: boolean }[]
  pdfs: { url: string; name: string; label: string; bytes: Uint8Array }[]
  photos: number
  /** Booking tools found on the site (Bookingmood…): their prices and extras load inside the widget, out of reach. */
  widgets: string[]
}

const bareHost = (h: string) => h.toLowerCase().replace(/^www\./, '')
const decode = (s: string) => s.replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").trim()
const attr = (tag: string, name: string) => {
  const m = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'))
  return m ? decode(m[1] ?? m[2] ?? m[3] ?? '') : ''
}
const SKIP_EXT = /\.(jpe?g|png|gif|webp|svg|ico|css|js|json|xml|zip|rar|mp4|mp3|mov|avi|docx?|xlsx?|pptx?)$/i
const PHOTO_EXT = /\.(jpe?g|png|webp)(\?|$)/i
const NOT_A_PHOTO = /(logo|icon|sprite|favicon|flag|avatar|badge|payment|visa|mastercard|paypal|arrow|placeholder|loader|pixel|banner-ad)/i

// Words that mark a useful page, in the 5 app languages (and a few common site words).
const GOOD = [
  /(cen|price|preis|tarif|cennik|kosten|sezon|season|saison)/i,
  /(podmienk|podmínk|condition|bedingung|regulamin|terms|vop|agb|warunki|pravidl|rules)/i,
  /(faq|otázk|otazk|fragen|pytania|questions|caste|časté|info)/i,
  /(kontakt|contact|o-nas|about|uber-uns|über|o-nás)/i,
  /(karavan|obytn|vozidl|vozid|auto|van|camper|wohnmobil|fahrzeug|kamper|flot|fleet|motorhome|vehicle|model)/i,
  /(rezerv|book|buchen|vybaven|equipment|ausstattung|wyposa|extra|doplnk|príslu|prisl|zubeh)/i,
]
const BAD = /(blog|news|aktuality|clanok|article|gallery|galeria|kariera|career|login|cart|kosik|privacy|cookies|gdpr|ochrana-osobnych|datenschutz|impressum|tag\/|category\/|author\/|wp-json|feed)/i

/** How useful a link looks (higher first); -1 = skip. */
export function scoreLink(url: string, text: string): number {
  const hay = `${decodeURIComponent(url).toLowerCase()} ${text.toLowerCase()}`
  if (BAD.test(hay)) return -1
  return GOOD.reduce((n, re) => n + (re.test(hay) ? 1 : 0), 0)
}

/** Links on the page: same site (www ignored), no files, no anchors; PDFs separately. */
export function extractLinks(html: string, base: URL): { pages: { url: string; text: string }[]; pdfs: { url: string; text: string }[] } {
  const pages = new Map<string, string>()
  const pdfs = new Map<string, string>()
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html))) {
    const href = attr(m[1], 'href')
    if (!href || /^(mailto:|tel:|javascript:|#)/i.test(href)) continue
    let u: URL
    try { u = new URL(href, base) } catch { continue }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') continue
    if (bareHost(u.hostname) !== bareHost(base.hostname)) continue
    u.hash = ''
    const text = htmlToText(m[2]).replace(/\s+/g, ' ').slice(0, 120)
    const key = u.toString()
    if (/\.pdf$/i.test(u.pathname)) { if (!pdfs.has(key)) pdfs.set(key, text); continue }
    if (SKIP_EXT.test(u.pathname)) continue
    if (!pages.has(key) || (!pages.get(key) && text)) pages.set(key, text)
  }
  return { pages: [...pages].map(([url, text]) => ({ url, text })), pdfs: [...pdfs].map(([url, text]) => ({ url, text })) }
}

/** Photos become text lines "[photo: address | description]" where they stand. */
export function markPhotos(html: string, base: URL): { html: string; count: number } {
  let count = 0
  const seen = new Set<string>()
  const out = html.replace(/<img\b[^>]*>/gi, (tag) => {
    if (count >= CRAWL_LIMITS.photosPerPage) return ' '
    const srcset = attr(tag, 'srcset') || attr(tag, 'data-srcset')
    const biggest = srcset ? srcset.split(',').map((s) => s.trim().split(/\s+/)[0]).filter(Boolean).pop() ?? '' : ''
    const src = attr(tag, 'data-src') || attr(tag, 'data-lazy-src') || biggest || attr(tag, 'src')
    const alt = attr(tag, 'alt').replace(/[|\]\n]/g, ' ').slice(0, 120)
    if (!src || src.startsWith('data:')) return ' '
    let u: URL
    try { u = new URL(src, base) } catch { return ' ' }
    if ((u.protocol !== 'https:' && u.protocol !== 'http:') || !PHOTO_EXT.test(u.pathname) || NOT_A_PHOTO.test(`${u.pathname} ${alt}`)) return ' '
    const w = Number(attr(tag, 'width')), h = Number(attr(tag, 'height'))
    if ((w && w < 200) || (h && h < 150)) return ' '
    const key = u.toString()
    if (seen.has(key)) return ' '
    seen.add(key)
    count++
    return `<p>[photo: ${key}${alt ? ` | ${alt}` : ''}]</p>`
  })
  return { html: out, count }
}

// Booking tools that show prices, calendar and extras inside their own widget (loaded by
// JavaScript from their servers), so the site's text doesn't contain them.
const WIDGETS: [string, RegExp][] = [
  ['Bookingmood', /bookingmood\./i], ['Lodgify', /lodgify\./i], ['Smoobu', /smoobu\./i], ['Beds24', /beds24\./i],
  ['Checkfront', /checkfront\./i], ['Hostaway', /hostaway\./i], ['Guesty', /guesty\./i], ['Booking Experts', /bookingexperts\./i],
  ['Rentlio', /rentlio\./i], ['Bókun', /bokun\./i], ['FareHarbor', /fareharbor\./i], ['Wheelbase', /wheelbasepro\.|wheelbase\.io/i],
  ['CamperFleet', /camperfleet\./i], ['Campanda', /campanda\./i],
]

/** Names of the booking tools whose widget or link is on the page. */
export function detectBookingWidgets(html: string): string[] {
  const tags = (html.match(/<(iframe|script|a|link|div)\b[^>]*>/gi) ?? []).join(' ')
  return WIDGETS.filter(([, re]) => re.test(tags)).map(([name]) => name)
}

/** robots.txt rules for us: the longest matching Allow/Disallow wins. */
export function robotsAllows(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = []
  let cur: { agents: string[]; rules: { allow: boolean; path: string }[] } | null = null
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim()
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i)
    if (!m) continue
    const key = m[1].toLowerCase(), val = m[2].trim()
    if (key === 'user-agent') {
      if (!cur || cur.rules.length) { cur = { agents: [], rules: [] }; groups.push(cur) }
      cur.agents.push(val.toLowerCase())
    } else if ((key === 'disallow' || key === 'allow') && cur) {
      if (key === 'disallow' && !val) continue
      cur.rules.push({ allow: key === 'allow', path: val })
    }
  }
  const mine = groups.filter((g) => g.agents.some((a) => a.includes('camperflow')))
  const rules = (mine.length ? mine : groups.filter((g) => g.agents.includes('*'))).flatMap((g) => g.rules)
  let best: { allow: boolean; len: number } | null = null
  for (const r of rules) {
    const pattern = r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$')
    if (new RegExp(`^${pattern}`).test(path) && (!best || r.path.length > best.len || (r.path.length === best.len && r.allow))) {
      best = { allow: r.allow, len: r.path.length }
    }
  }
  return best ? best.allow : true
}

function pageText(html: string, url: URL): { text: string; photos: number } {
  const marked = markPhotos(html, url)
  return { text: htmlToText(marked.html).slice(0, CRAWL_LIMITS.pageChars), photos: marked.count }
}

/** A safe file name for a linked PDF. */
function pdfName(url: string): string {
  let base = 'document.pdf'
  try { base = decodeURIComponent(new URL(url).pathname.split('/').pop() || base) } catch { /* keep default */ }
  return /\.pdf$/i.test(base) ? base.slice(-120) : `${base.slice(0, 115)}.pdf`
}

export async function crawlSite(raw: string): Promise<CrawlResult | { error: CrawlError }> {
  const started = Date.now()
  const start = checkUrl(/^https?:\/\//i.test(raw.trim()) ? raw : `https://${raw.trim()}`)
  if (!start) return { error: 'bad_url' }

  const robotsRes = await fetchPublic(new URL('/robots.txt', start).toString(), 'page', 200_000)
  const robots = 'error' in robotsRes || !robotsRes.type.includes('text/plain') ? '' : robotsRes.body.toString('utf-8')
  if (!robotsAllows(robots, start.pathname || '/')) return { error: 'robots_blocked' }

  const home = await fetchPublic(start.toString(), 'page')
  if ('error' in home) return { error: home.error }
  const homeUrl = new URL(home.url)
  const homeHtml = home.body.toString('utf-8')
  const lang = (homeHtml.match(/<html\b[^>]*\slang\s*=\s*["']?([a-z]{2})/i)?.[1] ?? null)?.toLowerCase() ?? null

  const links = extractLinks(homeHtml, homeUrl)
  const queue = links.pages
    .filter((l) => l.url !== homeUrl.toString() && robotsAllows(robots, new URL(l.url).pathname))
    .map((l, i) => ({ ...l, score: scoreLink(l.url, l.text), i }))
    .filter((l) => l.score >= 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, CRAWL_LIMITS.maxPages - 1)

  const first = pageText(homeHtml, homeUrl)
  const pages: { url: string; ok: boolean; text?: string }[] = [{ url: homeUrl.toString(), ok: true, text: first.text }]
  let photos = first.photos
  const widgets = new Set(detectBookingWidgets(homeHtml))
  const pdfLinks = new Map(links.pdfs.map((p) => [p.url, p.text]))

  for (let i = 0; i < queue.length; i += 5) {
    if (Date.now() - started > CRAWL_LIMITS.deadlineMs) break
    const batch = await Promise.all(queue.slice(i, i + 5).map(async (l) => {
      const r = await fetchPublic(l.url, 'page')
      if ('error' in r || r.type.includes('text/plain')) return { url: l.url, ok: false }
      const u = new URL(r.url)
      if (bareHost(u.hostname) !== bareHost(homeUrl.hostname)) return { url: l.url, ok: false }
      const html = r.body.toString('utf-8')
      for (const p of extractLinks(html, u).pdfs) if (!pdfLinks.has(p.url)) pdfLinks.set(p.url, p.text)
      for (const w of detectBookingWidgets(html)) widgets.add(w)
      const t = pageText(html, u)
      photos += t.photos
      return { url: r.url, ok: t.text.length >= 20, text: t.text }
    }))
    pages.push(...batch)
  }

  let budget = CRAWL_LIMITS.totalChars
  const parts: string[] = []
  for (const p of pages) {
    if (!p.ok || !p.text || budget <= 0) continue
    const text = p.text.slice(0, budget)
    budget -= text.length
    parts.push(`=== ${p.url} ===\n${text}`)
  }

  // Linked PDFs: terms and price lists first.
  const wanted = [...pdfLinks]
    .filter(([url]) => robotsAllows(robots, new URL(url).pathname))
    .map(([url, text], i) => ({ url, text, score: scoreLink(url, text), i }))
    .filter((p) => p.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, CRAWL_LIMITS.maxPdfs)
  const pdfs: CrawlResult['pdfs'] = []
  if (Date.now() - started < CRAWL_LIMITS.deadlineMs + 10_000) {
    const got = await Promise.all(wanted.map(async (p) => {
      const r = await fetchPublic(p.url, 'pdf', CRAWL_LIMITS.pdfBytes)
      return 'error' in r || r.body.length < 100 ? null : { url: r.url, name: pdfName(r.url), label: p.text, bytes: new Uint8Array(r.body) }
    }))
    for (const g of got) if (g) pdfs.push(g)
  }

  return { host: bareHost(homeUrl.hostname), lang, text: parts.join('\n\n'), pages: pages.map(({ url, ok }) => ({ url, ok })), pdfs, photos, widgets: [...widgets] }
}
