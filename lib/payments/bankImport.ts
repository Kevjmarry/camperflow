// Guest payments part 4: match a bank statement to open payment requests. Pure functions (no DB),
// used in the browser on the Reports page and in the e2e tests. Reads CAMT.053 (ISO 20022 XML,
// offered by most EU banks) and CSV exports (any column order: the amount column is found by its
// header, the reference by searching the whole row). Only incoming money (credits) is used.
// Nothing is marked here: staff confirm the proposed matches, then each goes through "Received".

export interface StatementEntry { date: string | null; amount: number; currency: string | null; text: string }
export interface OpenPayment { id: string; number: string; bookingNumber: string; open: number; currency: string; dueDate: string | null }
export interface Match { entry: StatementEntry; payments: { id: string; number: string; amount: number }[]; by: 'number' | 'booking' | null; leftover: number }

/** "1 234,56", "1.234,56", "1,234.56", "-12.5" → number (NaN when not a number). */
export function parseAmount(raw: string): number {
  let s = raw.replace(/[\s ']/g, '').replace(/[^\d,.\-+]/g, '')
  if (!s || !/\d/.test(s)) return NaN
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.')
  if (lastComma > lastDot) s = s.replace(/\./g, '').replace(',', '.')
  else s = s.replace(/,/g, '')
  return Number(s)
}

const tag = (xml: string, name: string) => {
  const m = xml.match(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`))
  return m ? m[1] : null
}
const allTags = (xml: string, name: string) =>
  Array.from(xml.matchAll(new RegExp(`<(?:\\w+:)?${name}\\b[^>]*>([\\s\\S]*?)</(?:\\w+:)?${name}>`, 'g'))).map((m) => m[1])
const unescape = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')

/** CAMT.053 / CAMT.054: every credit entry with its amount, currency, date and remittance text. */
export function parseCamt(xml: string): StatementEntry[] {
  return allTags(xml, 'Ntry').flatMap((n) => {
    if ((tag(n, 'CdtDbtInd') ?? '').trim() !== 'CRDT') return []
    const amtM = n.match(/<(?:\w+:)?Amt\b([^>]*)>([^<]+)<\/(?:\w+:)?Amt>/)
    const ccy = amtM?.[1].match(/Ccy="([A-Z]{3})"/)?.[1] ?? null
    const amount = amtM ? parseAmount(amtM[2]) : NaN
    if (!(amount > 0)) return []
    const date = (tag(tag(n, 'BookgDt') ?? '', 'Dt') ?? tag(tag(n, 'ValDt') ?? '', 'Dt') ?? '').trim().slice(0, 10) || null
    const text = unescape([...allTags(n, 'Ustrd'), ...allTags(n, 'Ref'), ...allTags(n, 'EndToEndId'), ...allTags(n, 'AddtlNtryInf'), ...allTags(n, 'AddtlTxInf'), ...allTags(n, 'Nm')].join(' ')).replace(/\s+/g, ' ').trim()
    return [{ date, amount: Math.round(amount * 100) / 100, currency: ccy, text }]
  })
}

/** Split CSV text into rows (; , or tab separated; quoted fields). */
export function csvRows(text: string): string[][] {
  const first = text.split(/\r?\n/).find((l) => l.trim()) ?? ''
  const sep = [';', '\t', ','].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0]
  const rows: string[][] = []
  let row: string[] = [], cell = '', q = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (ch === '"') q = false
      else cell += ch
    } else if (ch === '"') q = true
    else if (ch === sep) { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      row.push(cell); cell = ''
      if (row.some((c) => c.trim())) rows.push(row)
      row = []
    } else cell += ch
  }
  row.push(cell)
  if (row.some((c) => c.trim())) rows.push(row)
  return rows
}

const AMOUNT_HEADER = /amount|betrag|suma|čiastka|ciastka|částka|castka|kwota|credit|haben|kredit|príjem|prijem|uznania|wpływ/i
const DATE_HEADER = /date|datum|dátum|data|buchung|zaúčt/i
const CURRENCY_HEADER = /currency|währung|mena|měna|mena|waluta|ccy/i

/** A bank CSV export: credits only (positive amounts). */
export function parseCsvStatement(text: string): StatementEntry[] {
  const rows = csvRows(text.replace(/^﻿/, ''))
  if (rows.length < 2) return []
  const head = rows[0].map((h) => h.trim())
  let amountCol = head.findIndex((h) => AMOUNT_HEADER.test(h))
  if (amountCol < 0) {
    // No known header: the column that is a number in most rows.
    const counts = head.map((_, i) => rows.slice(1).filter((r) => Number.isFinite(parseAmount(r[i] ?? '')) && /[.,]\d{1,2}$|^\s*-?\d+\s*$/.test((r[i] ?? '').trim())).length)
    amountCol = counts.indexOf(Math.max(...counts))
  }
  const dateCol = head.findIndex((h) => DATE_HEADER.test(h))
  const curCol = head.findIndex((h) => CURRENCY_HEADER.test(h))
  return rows.slice(1).flatMap((r) => {
    const amount = parseAmount(r[amountCol] ?? '')
    if (!(amount > 0)) return []
    const rawDate = dateCol >= 0 ? (r[dateCol] ?? '').trim() : ''
    const dm = rawDate.match(/^(\d{4})-(\d{2})-(\d{2})/) ?? rawDate.match(/^(\d{1,2})[./](\d{1,2})[./](\d{4})/)
    const date = dm ? (dm[1].length === 4 ? `${dm[1]}-${dm[2]}-${dm[3]}` : `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`) : null
    const currency = curCol >= 0 && /^[A-Z]{3}$/.test((r[curCol] ?? '').trim()) ? (r[curCol] ?? '').trim() : null
    return [{ date, amount: Math.round(amount * 100) / 100, currency, text: r.filter((_, i) => i !== amountCol).join(' ').replace(/\s+/g, ' ').trim() }]
  })
}

export function parseStatement(text: string): StatementEntry[] {
  return /<(?:\w+:)?(BkToCstmrStmt|BkToCstmrDbtCdtNtfctn|Ntry)\b/.test(text) ? parseCamt(text) : parseCsvStatement(text)
}

const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, '')

/**
 * Each credit → the open requests it pays: by pro forma number (PF-2026-0007, also written
 * without dashes or spaces), else by booking number (all open requests of that booking, oldest
 * due first). The amount is spread in that order; what does not fit is `leftover`.
 */
export function matchStatement(entries: StatementEntry[], open: OpenPayment[]): Match[] {
  const left = new Map(open.map((p) => [p.id, p.open]))
  return entries.map((entry) => {
    const text = squash(entry.text)
    let targets = open.filter((p) => text.includes(squash(p.number)))
    let by: Match['by'] = targets.length ? 'number' : null
    if (!targets.length) {
      const bookings = new Set(open.filter((p) => p.bookingNumber && squash(p.bookingNumber).length >= 4 && text.includes(squash(p.bookingNumber))).map((p) => p.bookingNumber))
      targets = open.filter((p) => bookings.has(p.bookingNumber))
      by = targets.length ? 'booking' : null
    }
    targets = targets
      .filter((p) => !entry.currency || p.currency === entry.currency)
      .sort((a, b) => (a.dueDate ?? '9999').localeCompare(b.dueDate ?? '9999'))
    let rest = entry.amount
    const payments: Match['payments'] = []
    for (const p of targets) {
      const can = Math.round(Math.min(rest, left.get(p.id) ?? 0) * 100) / 100
      if (can <= 0) continue
      payments.push({ id: p.id, number: p.number, amount: can })
      left.set(p.id, Math.round(((left.get(p.id) ?? 0) - can) * 100) / 100)
      rest = Math.round((rest - can) * 100) / 100
    }
    return { entry, payments, by: payments.length ? by : null, leftover: rest }
  })
}

/** Accounting export (part 5-lite): one CSV row per received payment / invoice task. */
export interface ExportRow {
  number: string; bookingNumber: string; customer: string; kind: string; method: string
  amount: number; paid: number; currency: string; paidAt: string | null; invoice: string; dueDate: string | null
  /** 238: the company day of paidAt (else its UTC day), and the amount given back. */
  paidDay?: string | null; refunded?: number | null
}
export function paymentsCsv(rows: ExportRow[]): string {
  const esc = (v: string | number | null) => {
    const s = v == null ? '' : String(v)
    return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const head = ['Pro forma', 'Booking', 'Customer', 'Type', 'Method', 'Requested', 'Received', 'Currency', 'Received on', 'Tax invoice', 'Due', 'Refunded']
  return [head, ...rows.map((r) => [r.number, r.bookingNumber, r.customer, r.kind, r.method, r.amount.toFixed(2), r.paid.toFixed(2), r.currency, r.paidDay ?? (r.paidAt ? r.paidAt.slice(0, 10) : ''), r.invoice, r.dueDate ?? '', r.refunded ? r.refunded.toFixed(2) : ''])]
    .map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n'
}
