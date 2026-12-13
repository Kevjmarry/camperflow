// Customer import (CSV): Bookingmood contacts export or a generic CSV → cleaned contacts →
// preview rows (create / update / skip / error). Pure functions: the import page runs them in the
// browser for the preview, and /api/staff/customers/import runs cleanContact + matchExisting +
// fillsFor again on the server before writing anything.
//
// Rules (Kevin 2026-12-13): match an existing client of the same company by e-mail first, then by a
// real phone number; never by name, never on a placeholder phone. A match only fills empty fields.
// Rows of one file with the same e-mail or phone are merged. Test rows are skipped (staff can tick
// them back in). Imported leads are never opted in to marketing unless the file says so.

import { parseCsv } from './parseCsv'
import { isPlaceholderPhone } from '../placeholders'

export type SourceType = 'bookingmood_contacts' | 'csv'

export interface ImportContact {
  sourceType: SourceType
  sourceContactId: string | null
  fullName: string
  email: string
  phone: string
  companyName: string
  notes: string
  address: string
  language: string
  sourceCreatedAt: string | null
  /** Explicit marketing opt-in from the file; null when the file has no such column. */
  marketingOptIn: boolean | null
}

export interface ExistingCustomer {
  id: string
  full_name: string | null
  email: string | null
  phone: string | null
  company_name?: string | null
  notes?: string | null
  address?: string | null
  language?: string | null
  source_type?: string | null
  source_contact_id?: string | null
  source_created_at?: string | null
  marketing_opt_in?: boolean | null
}

export type Warning = 'phone_invalid' | 'phone_placeholder' | 'email_from_company' | 'no_contact'
export type SkipReason = 'empty' | 'test' | 'up_to_date'
export type Action = 'create' | 'update' | 'skip' | 'error'

export interface PreviewRow {
  key: string
  /** Line numbers in the file (header = line 1); more than one when rows were merged. */
  lines: number[]
  contact: ImportContact
  /** What the row does by default. */
  action: Action
  /** What it does when applied (also for a test row staff tick back in); null = nothing to apply. */
  applyAction: 'create' | 'update' | null
  reason: SkipReason | 'email_invalid' | null
  warnings: Warning[]
  mergedCount: number
  matchId: string | null
  /** Columns an update would fill (empty on the existing client). */
  fills: string[]
  testRow: boolean
  defaultSelected: boolean
  /** Bookingmood's sms_opt_in as found in the file (shown only; not marketing consent). */
  smsOptIn: string | null
}

export const LIMITS = {
  full_name: 200, email: 254, phone: 20, company_name: 200, notes: 2000, address: 500, language: 20, source_contact_id: 100,
} as const

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const EMAIL_FIND_RE = /[^\s@,;<>()"']+@[^\s@,;<>()"']+\.[^\s@,;<>()"']+/

export const clean = (v: unknown): string => (typeof v === 'string' ? v : v == null ? '' : String(v)).replace(/\s+/g, ' ').trim()
export const isValidEmail = (v: string) => v.length <= LIMITS.email && EMAIL_RE.test(v)

/** E.164 where possible. Placeholders and numbers that can't be read come back empty, with a warning. */
export function normalizePhone(raw: unknown): { phone: string; warning: Warning | null } {
  const s0 = clean(raw)
  if (!s0) return { phone: '', warning: null }
  if (isPlaceholderPhone(s0)) return { phone: '', warning: 'phone_placeholder' }
  let s = s0.replace(/[\s\-().\/]/g, '').replace(/^\+{2,}/, '+')
  if (s.startsWith('+00')) s = '+' + s.slice(3)
  else if (s.startsWith('00')) s = '+' + s.slice(2)
  if (!/^\+?\d+$/.test(s)) return { phone: '', warning: 'phone_invalid' }
  if (!s.startsWith('+')) {
    if (/^0\d{9}$/.test(s)) s = '+421' + s.slice(1)
    else if (/^9\d{8}$/.test(s)) s = '+421' + s
    else if (/^[1-9]\d{10,14}$/.test(s)) s = '+' + s
    else return { phone: '', warning: 'phone_invalid' }
  }
  if (!/^\+[1-9]\d{7,14}$/.test(s)) return { phone: '', warning: 'phone_invalid' }
  if (isPlaceholderPhone(s)) return { phone: '', warning: 'phone_placeholder' }
  return { phone: s, warning: null }
}

/** Cleans one contact (idempotent): whitespace, lower-case e-mail, E.164 phone, e-mail out of company name, limits. */
export function cleanContact(c: ImportContact): { contact: ImportContact; warnings: Warning[]; emailInvalid: boolean } {
  const warnings: Warning[] = []
  let email = clean(c.email).toLowerCase()
  let companyName = clean(c.companyName)
  const found = companyName.match(EMAIL_FIND_RE)
  if (found) {
    if (!email) { email = found[0].toLowerCase(); warnings.push('email_from_company') }
    companyName = clean(companyName.replace(found[0], ''))
  }
  const { phone, warning } = normalizePhone(c.phone)
  if (warning) warnings.push(warning)
  const emailInvalid = !!email && !isValidEmail(email)
  const created = clean(c.sourceCreatedAt)
  const contact: ImportContact = {
    sourceType: c.sourceType === 'bookingmood_contacts' ? 'bookingmood_contacts' : 'csv',
    sourceContactId: clean(c.sourceContactId).slice(0, LIMITS.source_contact_id) || null,
    fullName: clean(c.fullName).slice(0, LIMITS.full_name),
    email,
    phone,
    companyName: companyName.slice(0, LIMITS.company_name),
    notes: clean(c.notes).slice(0, LIMITS.notes),
    address: clean(c.address).slice(0, LIMITS.address),
    language: clean(c.language).slice(0, LIMITS.language),
    sourceCreatedAt: created && !Number.isNaN(Date.parse(created)) ? new Date(created).toISOString() : null,
    marketingOptIn: c.marketingOptIn === true ? true : c.marketingOptIn === false ? false : null,
  }
  if (!contact.email && !contact.phone && contact.fullName) warnings.push('no_contact')
  return { contact, warnings, emailInvalid }
}

// ── Format detection and column mapping ─────────────────────────────────────

const lower = (h: string) => h.trim().toLowerCase().replace(/[\s-]+/g, '_')
const ALIASES: Record<string, string[]> = {
  name: ['name', 'full_name', 'fullname', 'customer_name', 'guest_name', 'customer', 'guest', 'contact_name'],
  first: ['first_name', 'firstname', 'given_name'],
  last: ['last_name', 'lastname', 'surname', 'family_name'],
  email: ['email', 'e_mail', 'mail', 'email_address'],
  phone: ['phone', 'telephone', 'tel', 'mobile', 'phone_number', 'mobile_phone'],
  company: ['company_name', 'company', 'organisation', 'organization'],
  notes: ['notes', 'note', 'comments', 'comment'],
  address: ['address', 'full_address'],
  language: ['language', 'lang', 'locale'],
  created: ['created_at', 'created', 'date_created'],
  id: ['id', 'contact_id'],
  optIn: ['marketing_opt_in', 'marketing_consent', 'newsletter', 'marketing', 'opt_in', 'consent'],
}

export type Format = 'bookingmood_contacts' | 'csv'

export function detectFormat(headers: string[]): Format | null {
  const h = new Set(headers.map(lower))
  if (['id', 'email', 'phone', 'first_name', 'last_name', 'organization_id', 'sms_opt_in'].every((k) => h.has(k))) return 'bookingmood_contacts'
  const has = (k: string) => ALIASES[k].some((a) => h.has(a))
  const named = has('name') || (has('first') && has('last'))
  return named && (has('email') || has('phone')) ? 'csv' : null
}

function picker(row: Record<string, string>) {
  const byKey = new Map(Object.entries(row).map(([k, v]) => [lower(k), v]))
  return (k: string) => {
    for (const a of ALIASES[k] ?? [k]) { const v = byKey.get(a); if (v != null && clean(v)) return v }
    return ''
  }
}

const yesNo = (v: string): boolean | null => {
  const s = clean(v).toLowerCase()
  if (['true', 'yes', '1', 'y', 'ano', 'áno', 'ja', 'tak'].includes(s)) return true
  if (['false', 'no', '0', 'n', 'nie', 'ne', 'nein'].includes(s)) return false
  return null
}

export function contactFromRow(row: Record<string, string>, format: Format): { contact: ImportContact; smsOptIn: string | null } {
  const get = picker(row)
  if (format === 'bookingmood_contacts') {
    const joined = clean([row.first_name, row.last_name].filter((x) => clean(x)).join(' '))
    const address = clean(row.address) || [row.street, row.street2, row.zip, row.city, row.country].map(clean).filter(Boolean).join(', ')
    return {
      contact: {
        sourceType: 'bookingmood_contacts', sourceContactId: clean(row.id) || null,
        fullName: joined || clean(row.name), email: row.email ?? '', phone: row.phone ?? '',
        companyName: row.company_name ?? '', notes: row.notes ?? '', address, language: row.language ?? '',
        sourceCreatedAt: clean(row.created_at) || null, marketingOptIn: null,
      },
      smsOptIn: clean(row.sms_opt_in) || null,
    }
  }
  const joined = clean([get('first'), get('last')].filter((x) => clean(x)).join(' '))
  const optRaw = get('optIn')
  return {
    contact: {
      sourceType: 'csv', sourceContactId: clean(get('id')) || null,
      fullName: clean(get('name')) || joined, email: get('email'), phone: get('phone'),
      companyName: get('company'), notes: get('notes'), address: get('address'), language: get('language'),
      sourceCreatedAt: clean(get('created')) || null, marketingOptIn: optRaw ? yesNo(optRaw) : null,
    },
    smsOptIn: null,
  }
}

export function isTestContact(c: ImportContact): boolean {
  return /test/i.test(c.fullName) || /test/i.test(c.notes) || c.email.endsWith('@bookingmood.com')
}

// ── Matching an existing client and what an update would fill ────────────────

const normPhoneKey = (p: string | null | undefined) => {
  const { phone } = normalizePhone(p ?? '')
  return phone
}

export function matchExisting(existing: ExistingCustomer[], c: ImportContact): ExistingCustomer | null {
  if (c.sourceContactId) {
    const bySource = existing.find((e) => e.source_type === c.sourceType && e.source_contact_id === c.sourceContactId)
    if (bySource) return bySource
  }
  if (c.email) {
    const byEmail = existing.find((e) => (e.email ?? '').trim().toLowerCase() === c.email)
    if (byEmail) return byEmail
  }
  if (c.phone) {
    const byPhone = existing.find((e) => normPhoneKey(e.phone) === c.phone)
    if (byPhone) return byPhone
  }
  return null
}

/** Column → value for an update: only columns that are empty on the existing client. */
export function fillsFor(e: ExistingCustomer, c: ImportContact): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {}
  const empty = (v: unknown) => v == null || (typeof v === 'string' && v.trim() === '')
  const put = (col: keyof ExistingCustomer, v: string | boolean | null) => {
    if (v !== null && v !== '' && empty(e[col])) out[col] = v
  }
  put('full_name', c.fullName)
  put('email', c.email)
  // A placeholder number already stored counts as empty.
  if (c.phone && (empty(e.phone) || isPlaceholderPhone(e.phone))) out.phone = c.phone
  put('company_name', c.companyName)
  put('notes', c.notes)
  put('address', c.address)
  put('language', c.language)
  if (c.sourceContactId && empty(e.source_contact_id)) {
    out.source_type = c.sourceType
    out.source_contact_id = c.sourceContactId
  }
  put('source_created_at', c.sourceCreatedAt)
  if (c.marketingOptIn === true && e.marketing_opt_in == null) out.marketing_opt_in = true
  return out
}

// ── Preview ──────────────────────────────────────────────────────────────────

const filled = (c: ImportContact) =>
  [c.fullName, c.email, c.phone, c.companyName, c.notes, c.address, c.language].filter(Boolean).length

function mergeGroup(items: { contact: ImportContact; warnings: Warning[]; line: number; smsOptIn: string | null }[]) {
  const sorted = [...items].sort((a, b) => filled(b.contact) - filled(a.contact) || a.line - b.line)
  const first = <K extends keyof ImportContact>(k: K) => sorted.map((i) => i.contact[k]).find((v) => v !== '' && v != null) ?? sorted[0].contact[k]
  const notes = [...new Set(sorted.map((i) => i.contact.notes).filter(Boolean))].join(' | ').slice(0, LIMITS.notes)
  const dates = sorted.map((i) => i.contact.sourceCreatedAt).filter((d): d is string => !!d).sort()
  const opts = sorted.map((i) => i.contact.marketingOptIn)
  const contact: ImportContact = {
    sourceType: sorted[0].contact.sourceType,
    sourceContactId: first('sourceContactId'),
    fullName: first('fullName'), email: first('email'), phone: first('phone'),
    companyName: first('companyName'), notes, address: first('address'), language: first('language'),
    sourceCreatedAt: dates[0] ?? null,
    marketingOptIn: opts.includes(true) ? true : opts.includes(false) ? false : null,
  }
  const warnings = [...new Set(items.flatMap((i) => i.warnings))].filter((w) => w !== 'no_contact' || (!contact.email && !contact.phone))
  return { contact, warnings, lines: items.map((i) => i.line).sort((a, b) => a - b), smsOptIn: sorted[0].smsOptIn }
}

export interface PreviewResult {
  format: Format | null
  rows: PreviewRow[]
  totalLines: number
}

export function buildCustomerPreview(text: string, existing: ExistingCustomer[]): PreviewResult {
  const { headers, rows } = parseCsv(text)
  const format = detectFormat(headers)
  if (!format) return { format: null, rows: [], totalLines: rows.length }

  type Item = { contact: ImportContact; warnings: Warning[]; line: number; smsOptIn: string | null; emailInvalid: boolean }
  const items: Item[] = rows.map((r, i) => {
    const { contact: raw, smsOptIn } = contactFromRow(r, format)
    const { contact, warnings, emailInvalid } = cleanContact(raw)
    return { contact, warnings, line: i + 2, smsOptIn, emailInvalid }
  })

  const out: PreviewRow[] = []
  const finish = (
    key: string, lines: number[], contact: ImportContact, warnings: Warning[], mergedCount: number,
    smsOptIn: string | null, opts: { test?: boolean; emailInvalid?: boolean; empty?: boolean },
  ) => {
    const row: PreviewRow = {
      key, lines, contact, warnings, mergedCount, smsOptIn, testRow: !!opts.test,
      action: 'create', applyAction: 'create', reason: null, matchId: null, fills: [], defaultSelected: true,
    }
    if (opts.empty) Object.assign(row, { action: 'skip', applyAction: null, reason: 'empty', defaultSelected: false })
    else if (opts.emailInvalid) Object.assign(row, { action: 'error', applyAction: null, reason: 'email_invalid', defaultSelected: false })
    else {
      const match = matchExisting(existing, contact)
      if (match) {
        const fills = Object.keys(fillsFor(match, contact))
        row.matchId = match.id
        row.fills = fills
        if (fills.length) { row.action = 'update'; row.applyAction = 'update' }
        else Object.assign(row, { action: 'skip', applyAction: null, reason: 'up_to_date', defaultSelected: false })
      }
      if (opts.test && row.applyAction) Object.assign(row, { action: 'skip', reason: 'test', defaultSelected: false })
    }
    out.push(row)
  }

  // Empty, invalid and test rows stand alone; the rest merge on a shared e-mail or real phone.
  const mergeable: Item[] = []
  for (const it of items) {
    const c = it.contact
    if (!c.fullName && !c.email && !c.phone) finish(`l${it.line}`, [it.line], c, it.warnings, 1, it.smsOptIn, { empty: true })
    else if (it.emailInvalid) finish(`l${it.line}`, [it.line], c, it.warnings, 1, it.smsOptIn, { emailInvalid: true })
    else if (isTestContact(c)) finish(`l${it.line}`, [it.line], c, it.warnings, 1, it.smsOptIn, { test: true })
    else mergeable.push(it)
  }

  // Union-find over rows sharing an e-mail or phone.
  const parent = mergeable.map((_, i) => i)
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])))
  const seen = new Map<string, number>()
  mergeable.forEach((it, i) => {
    for (const k of [it.contact.email && `e:${it.contact.email}`, it.contact.phone && `p:${it.contact.phone}`]) {
      if (!k) continue
      const j = seen.get(k)
      if (j === undefined) seen.set(k, i)
      else parent[find(i)] = find(j)
    }
  })
  const groups = new Map<number, Item[]>()
  mergeable.forEach((it, i) => { const r = find(i); groups.set(r, [...(groups.get(r) ?? []), it]) })
  for (const g of groups.values()) {
    const m = mergeGroup(g)
    finish(`l${m.lines[0]}`, m.lines, m.contact, m.warnings, g.length, m.smsOptIn, {})
  }

  out.sort((a, b) => a.lines[0] - b.lines[0])
  return { format, rows: out, totalLines: rows.length }
}
