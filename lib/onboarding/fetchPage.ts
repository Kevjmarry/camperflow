// Epic setup item 32b: fetch a company's public FAQ page, safely (server-only). Also used by
// "Set up from your website" for the site's pages, linked PDFs and van photos.
// - http(s) only, default ports only (80/443), no user:password in the URL.
// - Every address the host name resolves to must be public: loopback, private, link-local,
//   carrier-grade NAT, multicast and IPv6 local ranges are refused. The check runs inside the
//   connection's own DNS lookup, so a name can't resolve to a public address for the check and a
//   private one for the connection. IP literals are checked directly.
// - At most 3 redirects, each checked again; 10 s timeout; 1.5 MB by default; HTML or plain text
//   only, unless a PDF or a photo is asked for.

import http from 'node:http'
import https from 'node:https'
import dns from 'node:dns'
import net from 'node:net'

export const PAGE_LIMITS = { maxBytes: 1_500_000, timeoutMs: 10_000, maxRedirects: 3, maxChars: 40_000 }
export type PageError = 'bad_url' | 'blocked_url' | 'unreachable' | 'too_large' | 'not_html'

function v4Public(ip: string): boolean {
  const p = ip.split('.').map(Number)
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false
  const [a, b] = p
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false
  if (a === 100 && b >= 64 && b <= 127) return false // carrier-grade NAT
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && (b === 168 || (b === 0 && p[2] === 0) || (b === 0 && p[2] === 2))) return false
  if (a === 198 && (b === 18 || b === 19 || (b === 51 && p[2] === 100))) return false
  if (a === 203 && b === 0 && p[2] === 113) return false
  return true
}

/** True only for a public unicast address. */
export function isPublicIp(ip: string): boolean {
  const kind = net.isIP(ip)
  if (kind === 4) return v4Public(ip)
  if (kind !== 6) return false
  const s = ip.toLowerCase()
  const mapped = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return v4Public(mapped[1])
  if (s === '::' || s === '::1' || s.startsWith('::ffff:')) return false
  if (/^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff')) return false // ULA, link-local, multicast
  if (s.startsWith('64:ff9b:') || s.startsWith('2001:db8') || s.startsWith('100:')) return false
  return true
}

/** The URL if it may be fetched at all (before DNS); null otherwise. */
export function checkUrl(raw: string): URL | null {
  let u: URL
  try { u = new URL(raw.trim()) } catch { return null }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
  if (u.username || u.password) return null
  if (u.port && !((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443'))) return null
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return null
  if (net.isIP(host) && !isPublicIp(host)) return null
  return u
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
const safeLookup = (hostname: string, options: dns.LookupOptions, cb: LookupCb) => {
  dns.lookup(hostname, { all: true }, (err, addrs) => {
    if (err) return cb(err, '')
    if (!addrs.length || addrs.some((a) => !isPublicIp(a.address))) {
      const e = new Error('blocked_url') as NodeJS.ErrnoException
      e.code = 'EBLOCKED'
      return cb(e, '')
    }
    if (options?.all) return cb(null, addrs)
    cb(null, addrs[0].address, addrs[0].family)
  })
}

// What a fetch may bring back: a page (HTML / plain text), a PDF (T&Cs or price list linked on the
// company's site) or a photo (a van's picture, copied into CamperFlow). Anything else is refused.
// An iCal feed (vehicle calendar sync) is served with many content types (text/calendar,
// text/plain, application/octet-stream...), so any type is taken; the iCal parser reads it.
export type FetchMode = 'page' | 'pdf' | 'image' | 'ical'
const ACCEPT: Record<FetchMode, { header: string; ok: RegExp; ua?: string }> = {
  page: { header: 'text/html,text/plain;q=0.9', ok: /text\/html|text\/plain|application\/xhtml/ },
  pdf: { header: 'application/pdf', ok: /application\/pdf/ },
  image: { header: 'image/jpeg,image/png,image/webp', ok: /image\/(jpeg|png|webp)/ },
  ical: { header: 'text/calendar, */*', ok: /(?:)/, ua: 'CamperFlow-iCal-Sync/1.0' },
}

function getOnce(u: URL, mode: FetchMode = 'page', maxBytes: number = PAGE_LIMITS.maxBytes): Promise<{ status: number; location?: string; type: string; body?: Buffer; error?: PageError }> {
  return new Promise((resolve) => {
    const mod = u.protocol === 'https:' ? https : http
    const req = mod.request(u, {
      method: 'GET', lookup: safeLookup as unknown as typeof dns.lookup, timeout: PAGE_LIMITS.timeoutMs,
      headers: { 'User-Agent': ACCEPT[mode].ua ?? 'CamperFlow-setup/1.0 (company website import)', Accept: ACCEPT[mode].header },
    }, (res) => {
      const status = res.statusCode ?? 0
      const type = String(res.headers['content-type'] ?? '').toLowerCase()
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, type, location: res.headers.location }) }
      if (status !== 200) { res.resume(); return resolve({ status, type, error: 'unreachable' }) }
      if (!ACCEPT[mode].ok.test(type)) { res.resume(); return resolve({ status, type, error: 'not_html' }) }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > maxBytes) { req.destroy(); resolve({ status, type, error: 'too_large' }) }
        else chunks.push(c)
      })
      res.on('end', () => resolve({ status, type, body: Buffer.concat(chunks) }))
      res.on('error', () => resolve({ status, type, error: 'unreachable' }))
    })
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, type: '', error: 'unreachable' }) })
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ status: 0, type: '', error: e.code === 'EBLOCKED' ? 'blocked_url' : 'unreachable' }))
    req.end()
  })
}

/** A public address's body (redirects followed and checked again), or why not. */
export async function fetchPublic(raw: string, mode: FetchMode = 'page', maxBytes: number = PAGE_LIMITS.maxBytes): Promise<{ url: string; type: string; body: Buffer } | { error: PageError }> {
  let u = checkUrl(raw)
  if (!u) return { error: 'bad_url' }
  for (let hop = 0; hop <= PAGE_LIMITS.maxRedirects; hop++) {
    const r = await getOnce(u, mode, maxBytes)
    if (r.error) return { error: r.error }
    if (r.location) {
      let next: URL | null = null
      try { next = checkUrl(new URL(r.location, u).toString()) } catch { next = null }
      if (!next) return { error: 'blocked_url' }
      u = next
      continue
    }
    return { url: u.toString(), type: r.type, body: r.body ?? Buffer.alloc(0) }
  }
  return { error: 'unreachable' }
}

const NAMED: Record<string, string> = {
  euro: '€', hellip: '…', ndash: '–', mdash: '—', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
  laquo: '«', raquo: '»', times: '×', deg: '°', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•', pound: '£', yen: '¥',
  cent: '¢', sect: '§', frac12: '½', shy: '',
}

/** Plain text of an HTML page: no scripts/styles, block elements on their own lines. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg|template)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/dt|\/dd|\/summary|\/details|\/tr|\/section|\/article)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Math.min(Number(n), 0x10ffff)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Math.min(parseInt(n, 16), 0x10ffff)))
    .replace(/&(euro|hellip|ndash|mdash|lsquo|rsquo|sbquo|ldquo|rdquo|bdquo|laquo|raquo|times|deg|copy|reg|trade|middot|bull|pound|yen|cent|sect|frac12|shy);/gi,
      (_, n: string) => NAMED[n.toLowerCase()] ?? ' ')
    .replace(/[ \t\f\v]+/g, ' ')
    .split('\n').map((l) => l.trim()).filter(Boolean).join('\n')
    .slice(0, PAGE_LIMITS.maxChars)
}

export async function fetchPublicPage(raw: string): Promise<{ url: string; text: string } | { error: PageError }> {
  const r = await fetchPublic(raw, 'page')
  if ('error' in r) return r
  const raw2 = r.body.toString('utf-8')
  const text = r.type.includes('text/plain') ? raw2.slice(0, PAGE_LIMITS.maxChars) : htmlToText(raw2)
  return text.length >= 20 ? { url: r.url, text } : { error: 'not_html' }
}
