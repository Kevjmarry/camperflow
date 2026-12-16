// Epic setup items 20 + 32b: lists found in a company's own documents or FAQ web page — FAQ
// questions and answers, extras with their price, and rental prices per season. Server-only.
// Same rules as extractSettings: one OpenAI call (gpt-4o-mini), every row must quote the line it
// came from, rows whose quote is not in the source or whose values fail the checks are dropped.
// Nothing is saved here: the manager ticks ✓ or corrects ✗ each row on the client.
// Preview deployments and IMPORT_DRY_RUN=1 use a small pattern reader instead (no OpenAI cost).

import { importDryRun } from './extractSettings'

export type ListKind = 'faq' | 'extras' | 'prices' | 'vans'
export const LIST_KINDS: readonly ListKind[] = ['faq', 'extras', 'prices', 'vans']

export interface FoundFaq { question: string; answer: string; quote: string; file: string }
export interface FoundExtra {
  name: string; price: number | null; per: 'booking' | 'day' | 'week' | 'free'; quote: string; file: string
  /** Migration 192: only for stays of these nights; free from this many nights. */
  min_nights?: number | null; max_nights?: number | null; free_from_nights?: number | null
}
export interface FoundPrice { season: string | null; dates: string | null; vehicle: string | null; price: number; min_stay: number | null; quote: string; file: string }
/** "Set up from your website": a van on the company's site, with its photo address when the page shows one. */
export interface FoundVan { name: string; make: string | null; model: string | null; year: number | null; seats: number | null; berths: number | null; photo: string | null; quote: string; file: string }
export interface FoundLists { faq: FoundFaq[]; extras: FoundExtra[]; prices: FoundPrice[]; vans: FoundVan[] }

type Doc = { name: string; text: string }
const MAX_ROWS = 40
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim()
const clip = (v: unknown, max: number): string | null => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''
  return s && s.length <= max ? s : null
}
const money = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : Number(String(v ?? '').replace(',', '.').replace(/[^\d.]/g, ''))
  return Number.isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) / 100 : null
}

/** The file the quote comes from, or null when it is not in the source (made up). */
function fileOf(quote: unknown, docs: Doc[]): { quote: string; file: string } | null {
  const q = clip(quote, 500)
  if (!q || q.length < 3) return null
  const doc = docs.find((d) => squash(d.text).includes(squash(q)))
  return doc ? { quote: q, file: doc.name } : null
}

/** Keeps only checked rows of the kinds asked for. */
export function checkLists(raw: unknown, docs: Doc[], kinds: readonly ListKind[]): FoundLists {
  const r = (raw ?? {}) as Record<string, unknown>
  const arr = (k: string) => (Array.isArray(r[k]) ? (r[k] as unknown[]) : []).slice(0, MAX_ROWS * 2)
  const out: FoundLists = { faq: [], extras: [], prices: [], vans: [] }

  if (kinds.includes('faq')) {
    const seen = new Set<string>()
    for (const it of arr('faq')) {
      const o = (it ?? {}) as Record<string, unknown>
      const question = clip(o.question, 300), answer = clip(o.answer, 1500)
      const src = fileOf(o.question, docs) // the question itself must be in the source
      if (!question || !answer || !src || seen.has(squash(question))) continue
      seen.add(squash(question))
      out.faq.push({ question, answer, quote: src.quote, file: src.file })
    }
  }
  if (kinds.includes('extras')) {
    for (const it of arr('extras')) {
      const o = (it ?? {}) as Record<string, unknown>
      const name = clip(o.name, 120), src = fileOf(o.quote, docs)
      const per = o.per === 'day' || o.per === 'week' || o.per === 'free' ? o.per : 'booking'
      const price = per === 'free' ? 0 : money(o.price)
      if (!name || !src || (per !== 'free' && price === null)) continue
      const nights = (v: unknown) => { const n = Number(v); return Number.isInteger(n) && n >= 1 && n <= 365 ? n : null }
      let min = nights(o.min_nights), max = nights(o.max_nights)
      if (min != null && max != null && min > max) { min = null; max = null }
      out.extras.push({ name, price, per, quote: src.quote, file: src.file, min_nights: min, max_nights: max, free_from_nights: nights(o.free_from_nights) })
    }
  }
  if (kinds.includes('prices')) {
    for (const it of arr('prices')) {
      const o = (it ?? {}) as Record<string, unknown>
      const price = money(o.price), src = fileOf(o.quote, docs)
      const min = Number(o.min_stay)
      if (price === null || price <= 0 || !src) continue
      // The price itself must be in the quoted line ("150", "150,00", "1 500"), never made up.
      const digits = src.quote.replace(/(\d)[\s.,'’](?=\d{3}\b)/g, '$1').replace(/[.,]\d{1,2}\b/g, '')
      if (!new RegExp(`(^|\\D)${Math.floor(price)}(\\D|$)`).test(digits)) continue
      out.prices.push({
        season: clip(o.season, 80), dates: clip(o.dates, 80), vehicle: clip(o.vehicle, 120), price,
        min_stay: Number.isInteger(min) && min >= 1 && min <= 365 ? min : null, quote: src.quote, file: src.file,
      })
    }
  }
  if (kinds.includes('vans')) {
    const seen = new Set<string>()
    const int = (v: unknown, min: number, max: number) => { const n = Number(v); return Number.isInteger(n) && n >= min && n <= max ? n : null }
    for (const it of arr('vans')) {
      const o = (it ?? {}) as Record<string, unknown>
      const name = clip(o.name, 120), src = fileOf(o.quote, docs)
      if (!name || !src || seen.has(squash(name))) continue
      seen.add(squash(name))
      // The photo must be one of the "[photo: …]" addresses in the same source (never made up).
      const photoRaw = clip(o.photo, 1000)
      const doc = docs.find((d) => d.name === src.file)
      const photo = photoRaw && /^https?:\/\//i.test(photoRaw) && doc?.text.includes(`[photo: ${photoRaw}`) ? photoRaw : null
      out.vans.push({
        name, make: clip(o.make, 80), model: clip(o.model, 80), year: int(o.year, 1950, 2100),
        seats: int(o.seats, 1, 20), berths: int(o.berths, 1, 20), photo, quote: src.quote, file: src.file,
      })
    }
  }
  out.faq = out.faq.slice(0, MAX_ROWS); out.extras = out.extras.slice(0, MAX_ROWS); out.prices = out.prices.slice(0, MAX_ROWS); out.vans = out.vans.slice(0, MAX_ROWS)
  return out
}

// Dry run: plain patterns, enough for the e2e documents and pages.
export function dryRunLists(docs: Doc[]): unknown {
  const faq: unknown[] = [], extras: unknown[] = [], prices: unknown[] = [], vans: unknown[] = []
  for (const d of docs) {
    const lines = d.text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
    lines.forEach((l, i) => {
      if (l.endsWith('?') && lines[i + 1] && !lines[i + 1].endsWith('?')) faq.push({ question: l, answer: lines[i + 1] })
      const x = l.match(/^Extra:\s*(.+?)\s*[-–]\s*(free|(\d+(?:[.,]\d+)?)\s*(?:EUR|€)\s*per\s*(day|night|booking|rental))/i)
      if (x) extras.push({ name: x[1], price: x[3] ?? 0, per: /free/i.test(x[2]) ? 'free' : /day|night/i.test(x[4] ?? '') ? 'day' : 'booking', quote: l })
      const p = l.match(/^(.+?)\s*\(([^)]+)\)\s*:\s*(\d+(?:[.,]\d+)?)\s*(?:EUR|€)/i)
      const min = l.match(/minimum\s*(\d+)/i)
      const v = l.match(/^Van:\s*(.+?)\s*\((.+?)\s+(.+?),\s*(\d{4})\)\s*[-–]\s*(\d+)\s*seats?,\s*(\d+)\s*berths?/i)
      if (v) {
        const ph = lines[i + 1]?.match(/^\[photo: (\S+)/)
        vans.push({ name: v[1], make: v[2], model: v[3], year: Number(v[4]), seats: Number(v[5]), berths: Number(v[6]), photo: ph ? ph[1] : null, quote: l })
      }
      if (p && !x && !v) prices.push({ season: p[1], dates: p[2], vehicle: null, price: p[3], min_stay: min ? Number(min[1]) : null, quote: l })
    })
  }
  return { faq, extras, prices, vans }
}

export async function extractLists(docs: Doc[], kinds: readonly ListKind[]): Promise<FoundLists> {
  const empty: FoundLists = { faq: [], extras: [], prices: [], vans: [] }
  if (docs.length === 0 || kinds.length === 0) return empty
  if (importDryRun()) return checkLists(dryRunLists(docs), docs, kinds)

  const apiKey = process.env.OPENAI_API_KEY
  if (!apiKey) throw new Error('OPENAI_API_KEY is not configured')

  const want: string[] = []
  if (kinds.includes('faq')) want.push(`"faq": [{"question": "...", "answer": "..."}] — questions guests ask and the company's answers. "question" copied exactly as written; "answer" the company's answer (copy it; shorten only if longer than 1500 characters).`)
  if (kinds.includes('extras')) want.push(`"extras": [{"name": "...", "price": 12.5, "per": "booking" | "day" | "week" | "free", "min_nights": null, "max_nights": null, "free_from_nights": null, "quote": "..."}] — optional extras or equipment the guest can add or gets free (bike rack, chairs, bedding, pet fee, a short-stay fee…). "per": "day" when charged per day or night, "week" when per week, "booking" when once per rental, "free" when included at no charge. "min_nights" / "max_nights" only when the text limits it to a stay length (e.g. "fee for stays under 5 nights" = max_nights 4; "unlimited km from 6 days" = min_nights 6); "free_from_nights" when it becomes free for longer stays (e.g. "free for rentals over 7 days" = 8). Else null.`)
  if (kinds.includes('prices')) want.push(`"prices": [{"season": "...", "dates": "...", "vehicle": "...", "price": 150, "min_stay": 5, "quote": "..."}] — rental prices per night or day. "season" its name if given (e.g. "High season"), "dates" the date range as written, "vehicle" the van/model name if the price is for one van (else null), "min_stay" the minimum nights/days if stated (else null). If a van only shows a range (e.g. "110 € – 170 € / day"), return two rows for it, the lowest and the highest price, with "season" and "dates" null.`)
  if (kinds.includes('vans')) want.push(`"vans": [{"name": "...", "make": "...", "model": "...", "year": 2022, "seats": 4, "berths": 4, "photo": "https://...", "quote": "..."}] — the vans/motorhomes the company rents out. "name" as the company calls it; "make" and "model" the manufacturer and model if stated (else null); "year", "seats" (travel seats, e.g. "6 osôb" / "6 Sitzplätze" / "6 persons" = 6) and "berths" (sleeping places, e.g. "6 lôžok" / "6 Schlafplätze" / "sleeps 6" = 6) only if stated for that van (else null); look at every van's own lines, as each van in a list usually has them. List every van; don't stop after the first few. "photo" is the address from a "[photo: address | description]" line that shows this van (near its name or description), copied exactly; null if none clearly belongs to it.`)

  const prompt = `You read a camper van rental company's own documents or web page to pre-fill its setup. The text can be in any language; keep names and answers in that language.

Return ONLY a JSON object with these keys:
${want.map((w) => `- ${w}`).join('\n')}

Rules:
1. Include only what the text states clearly. Never guess or calculate. Leave a list empty if nothing is found.
2. "quote" is the exact line the row comes from, copied character for character.
3. Prices as numbers without currency. At most ${MAX_ROWS} rows per list.

Text:
${docs.map((d) => `=== ${d.name} ===\n${d.text}`).join('\n\n')}`

  const response = await fetch('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-4o-mini', temperature: 0, response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] }),
  })
  if (!response.ok) throw new Error(`OpenAI ${response.status}`)
  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (typeof content !== 'string') throw new Error('OpenAI returned no content')
  return checkLists(JSON.parse(content), docs, kinds)
}
