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

export const CRAWL_LIMITS = { maxPages: 20, maxPdfs: 3, pageChars: 8_000, totalChars: 50_000, pdfBytes: 10 * 1024 * 1024, deadlineMs: 35_000, photosPerPage: 30 }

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
// A rental company's site may also sell vans or show news: rental pages first, sales and news last.
const RENTAL = /(prenaj|pren[aá]jom|po[zž]i[cč]ov|pron[aá]j|p[uů]j[cč]ov|rent|miet|vermiet|wynaj|wypo[zż]ycz|hire|verhuur|noleggio|alquiler|location)/i
const SALE = /(predaj|kúp|kup[ia]|sale|for-sale|kaufen|verkauf|sprzeda|prodej|skladom|na-sklade|shop|eshop|obchod|predajna|predajňa|bazar|occasion|used)/i
const NEWS = /(\b20\d\d\b|veltrh|výstav|vystav|messe|targi|event|akcia|novink|prázdnin|prazdnin|tipy|tips|ako-|how-to|prvykrat|prvýkrát)/i
// A page listing the vans (its links are the vans' own pages, with seasonal prices).
const VANS = /(karavan|obytn|camper|wohnmobil|motorhome|kamper|vozidl|fahrzeug|flot|fleet)/i
const BAD = /(blog|news|aktuality|clanok|article|gallery|galeria|kariera|career|login|cart|kosik|privacy|cookies|gdpr|ochrana-osobnych|datenschutz|impressum|tag\/|category\/|author\/|wp-json|feed|moj-ucet|my-account|account|konto|ucet\/|password|heslo|wp-login|wp-admin|checkout|pokladna)/i

/** How useful a link looks (higher first); -1 = skip. */
export function scoreLink(url: string, text: string): number {
  const hay = `${decodeURIComponent(url).toLowerCase()} ${text.toLowerCase()}`
  if (BAD.test(hay)) return -1
  const good = GOOD.reduce((n, re) => n + (re.test(hay) ? 1 : 0), 0)
  return good + (RENTAL.test(hay) ? 3 : 0) - (SALE.test(hay) ? 3 : 0) - (NEWS.test(hay) ? 2 : 0)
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
  // Another scheme (ftp://, file://…) is refused, not read as a host name after "https://".
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) && !/^https?:\/\//i.test(raw.trim())) return { error: 'bad_url' }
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
  // Candidates from every page read so far (so a van's own page, linked from the rental page, is
  // found too), best first; read 5 at a time until the page limit or the time is up.
  const tried = new Set<string>([homeUrl.toString()])
  const candidates = new Map<string, { url: string; score: number; i: number }>()
  let seq = 0
  const offer = (list: { url: string; text: string }[], bonus: number) => {
    for (const l of list) {
      if (tried.has(l.url) || candidates.has(l.url) || !robotsAllows(robots, new URL(l.url).pathname)) continue
      if (BAD.test(`${l.url} ${l.text}`.toLowerCase())) continue
      candidates.set(l.url, { url: l.url, score: scoreLink(l.url, l.text) + bonus, i: seq++ })
    }
  }
  // The home page's useful links (prices, terms, FAQ, contact, rental) are always read first.
  offer(links.pages, 0)
  for (const c of candidates.values()) {
    const hay = decodeURIComponent(c.url).toLowerCase()
    if (c.score > 0 && (GOOD.slice(0, 4).some((re) => re.test(hay)) || (RENTAL.test(hay) && VANS.test(hay)))) c.score += 10
  }
  const nextBatch = (n: number) => {
    const best = [...candidates.values()].sort((a, b) => b.score - a.score || a.i - b.i).slice(0, n)
    for (const b of best) { candidates.delete(b.url); tried.add(b.url) }
    return best
  }

  const first = pageText(homeHtml, homeUrl)
  const pages: { url: string; ok: boolean; text?: string }[] = [{ url: homeUrl.toString(), ok: true, text: first.text }]
  let photos = first.photos
  const widgets = new Set(detectBookingWidgets(homeHtml))
  const pdfLinks = new Map(links.pdfs.map((p) => [p.url, p.text]))

  while (pages.length < CRAWL_LIMITS.maxPages && candidates.size > 0) {
    if (Date.now() - started > CRAWL_LIMITS.deadlineMs) break
    const batch = await Promise.all(nextBatch(Math.min(5, CRAWL_LIMITS.maxPages - pages.length)).map(async (l) => {
      const r = await fetchPublic(l.url, 'page')
      if ('error' in r || r.type.includes('text/plain')) return { url: l.url, ok: false }
      const u = new URL(r.url)
      if (bareHost(u.hostname) !== bareHost(homeUrl.hostname)) return { url: l.url, ok: false }
      const html = r.body.toString('utf-8')
      const found = extractLinks(html, u)
      // Links on a rental page (its vans) rank a little higher than the same score elsewhere.
      const where = decodeURIComponent(u.pathname)
      offer(found.pages, (RENTAL.test(where) ? 1 : 0) + (VANS.test(where) ? 2 : 0))
      for (const p of found.pdfs) if (!pdfLinks.has(p.url)) pdfLinks.set(p.url, p.text)
      for (const w of detectBookingWidgets(html)) widgets.add(w)
      const t = pageText(html, u)
      photos += t.photos
      return { url: r.url, ok: t.text.length >= 20, text: t.text }
    }))
    pages.push(...batch)
  }

  // Menus and footers repeat on every page: lines already seen on an earlier page are left out,
  // and the text cap is shared fairly so the FAQ, terms and contact pages fit too.
  const seenLines = new Set<string>()
  const cleaned = pages.filter((p) => p.ok && p.text).map((p) => {
    const all = p.text!.split('\n')
    // Only lines seen on an earlier page go; a line repeated within one page ("6 lôžok" for
    // every van in a list) stays.
    const lines = all.filter((l) => {
      const key = l.trim().toLowerCase()
      return key.length < 4 || key.startsWith('[photo:') || !seenLines.has(key)
    })
    for (const l of all) seenLines.add(l.trim().toLowerCase())
    return { url: p.url, text: lines.join('\n') }
  })
  // Pages in reading order (home, then its most useful links, then deeper pages): each keeps up
  // to pageChars while leaving at least 1,200 characters for every page after it.
  const caps = new Map<number, number>()
  let left = CRAWL_LIMITS.totalChars
  cleaned.forEach((p, k) => {
    const cap = Math.max(0, Math.min(p.text.length, CRAWL_LIMITS.pageChars, left - 1_200 * (cleaned.length - k - 1)))
    caps.set(k, cap)
    left -= cap
  })
  const parts = cleaned.map((p, i) => `=== ${p.url} ===\n${p.text.slice(0, caps.get(i) ?? 0)}`)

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
