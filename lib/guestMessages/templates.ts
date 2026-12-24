// Guest messages, whole-e-mail editor (Kevin, 2026-12-22; migration 211). A company can rewrite a
// whole guest e-mail (subject + body) per language. Facts the guest must get (booking details,
// the 48-hour hold, the T&C note, a staff note, the check-in link) are locked blocks: a line
// holding only [[details]] etc. They can be moved, not removed; a stored text missing one still
// gets it at the end, so a guest never misses them. Plain module: used by the senders, the
// preview and the editor in the browser.

import { greetingName } from '@/lib/customers/names'

export type TemplateKey =
  | 'request_received' | 'request_approved' | 'request_declined'
  | 'payment_request' | 'payment_reminder' | 'payment_received' | 'invoice'
  | 'contract_copy' | 'checkin_link' | 'pickup_reminder' | 'voucher_payment' | 'voucher_sent'
export type BlockKey =
  | 'details' | 'hold' | 'terms' | 'note' | 'checkin'
  | 'payments' | 'bank' | 'notes' | 'portal' | 'received' | 'invoice' | 'pickup' | 'when' | 'trip' | 'contact'
  | 'voucher_pay' | 'card' | 'delivery' | 'voucher'

// PR 2 (2026-12-22): every guest e-mail. Anything that changes per booking/payment/voucher (amounts,
// bank details, links, codes, times) is a locked block; the rest is the company's to rewrite.
export const TEMPLATE_KEYS: readonly TemplateKey[] = [
  'request_received', 'request_approved', 'request_declined', 'payment_request', 'payment_reminder', 'payment_received', 'invoice',
  'contract_copy', 'checkin_link', 'pickup_reminder', 'voucher_payment', 'voucher_sent',
]
export const isTemplateKey = (k: string): k is TemplateKey => (TEMPLATE_KEYS as readonly string[]).includes(k)

/** The locked blocks of each e-mail, in their default order. */
export const TEMPLATE_BLOCKS: Record<TemplateKey, readonly BlockKey[]> = {
  request_received: ['details', 'hold', 'terms'],
  request_approved: ['details', 'note', 'checkin'],
  request_declined: ['note'],
  payment_request: ['payments', 'bank', 'notes', 'portal'],
  payment_reminder: ['payments', 'bank', 'notes', 'portal'],
  payment_received: ['received', 'invoice'],
  invoice: ['invoice'],
  contract_copy: [],
  checkin_link: ['pickup', 'checkin'],
  pickup_reminder: ['when', 'checkin', 'trip', 'contact'],
  voucher_payment: ['voucher_pay', 'bank', 'card', 'delivery'],
  voucher_sent: ['voucher'],
}

export const SUBJECT_MAX = 200
/** One translation request takes texts up to 2,000 characters. */
export const BODY_MAX = 2000

export const TEMPLATE_PLACEHOLDERS = ['customer_name', 'greeting_name', 'company_name', 'vehicle_name', 'pickup_date', 'return_date', 'booking_code', 'payment_number', 'voucher_number'] as const
export type Placeholder = typeof TEMPLATE_PLACEHOLDERS[number]
export type TemplateValues = Partial<Record<Placeholder, string | null>>

/** The words each e-mail can use (shown under its editor). */
const BOOKING: Placeholder[] = ['customer_name', 'greeting_name', 'company_name', 'vehicle_name', 'pickup_date', 'return_date', 'booking_code']
export const TEMPLATE_FIELDS: Record<TemplateKey, readonly Placeholder[]> = {
  request_received: ['customer_name', 'greeting_name', 'company_name', 'vehicle_name', 'pickup_date', 'return_date'],
  request_approved: BOOKING,
  request_declined: BOOKING,
  payment_request: [...BOOKING, 'payment_number'],
  payment_reminder: [...BOOKING, 'payment_number'],
  payment_received: [...BOOKING, 'payment_number'],
  invoice: [...BOOKING, 'payment_number'],
  contract_copy: ['customer_name', 'greeting_name', 'company_name', 'booking_code'],
  checkin_link: ['customer_name', 'greeting_name', 'company_name', 'booking_code', 'pickup_date'],
  pickup_reminder: ['customer_name', 'greeting_name', 'company_name', 'vehicle_name', 'pickup_date', 'booking_code'],
  voucher_payment: ['customer_name', 'greeting_name', 'company_name', 'voucher_number'],
  voucher_sent: ['customer_name', 'greeting_name', 'company_name', 'voucher_number'],
}
export type BlockValues = Partial<Record<BlockKey, string | null>>

export const blockToken = (b: BlockKey) => `[[${b}]]`
const TOKEN_LINE = /^\s*\[\[([a-z_]+)\]\]\s*$/

/** How often each block of the e-mail is in the text (each must be there exactly once). */
export function blockProblems(key: TemplateKey, body: string): { missing: BlockKey[]; doubled: BlockKey[] } {
  const counts = new Map<string, number>()
  for (const line of body.split('\n')) {
    const m = TOKEN_LINE.exec(line)
    if (m) counts.set(m[1], (counts.get(m[1]) ?? 0) + 1)
  }
  const blocks = TEMPLATE_BLOCKS[key]
  return { missing: blocks.filter((b) => !counts.get(b)), doubled: blocks.filter((b) => (counts.get(b) ?? 0) > 1) }
}

const PLACEHOLDER_RE = new RegExp(`\\{(${TEMPLATE_PLACEHOLDERS.join('|')})\\}`, 'g')

export function fillPlaceholders(s: string, values: TemplateValues): string {
  return s.replace(PLACEHOLDER_RE, (_, k: Placeholder) => values[k] ?? '')
}

/** 216: the greeting (first paragraph) names the guest the polite way for the language
 *  ({customer_name} there becomes {greeting_name}: "p. Novák" in SK/CS, the full name elsewhere). */
function greetingFirst(body: string): string {
  const text = body.replace(/\r\n/g, '\n')
  const cut = text.indexOf('\n\n')
  const head = cut === -1 ? text : text.slice(0, cut)
  return head.replace(/\{customer_name\}/g, '{greeting_name}') + (cut === -1 ? '' : text.slice(cut))
}
/** A greeting whose name came out empty ("Dobrý deň, ,") loses the stray comma and space. */
function tidyGreeting(text: string): string {
  const cut = text.indexOf('\n\n')
  const head = cut === -1 ? text : text.slice(0, cut)
  const clean = head.replace(/[ \t]+,/g, ',').replace(/,(\s*),/g, ',').replace(/[ \t]{2,}/g, ' ')
  return clean + (cut === -1 ? '' : text.slice(cut))
}

/** The e-mail text from a template: placeholders filled, each block line replaced by its text
 *  (an empty block takes its line away), missing blocks added at the end. */
export function renderBody(key: TemplateKey, body: string, values: TemplateValues, blocks: BlockValues): string {
  const { missing } = blockProblems(key, body)
  const withGreeting = greetingFirst(body)
  const src = missing.length ? `${withGreeting.trimEnd()}\n\n${missing.map(blockToken).join('\n\n')}` : withGreeting
  const vals: TemplateValues = { ...values, greeting_name: values.greeting_name ?? values.customer_name ?? '' }
  const seen = new Set<string>()
  const out: string[] = []
  for (const line of src.replace(/\r\n/g, '\n').split('\n')) {
    const m = TOKEN_LINE.exec(line)
    if (m && (TEMPLATE_BLOCKS[key] as readonly string[]).includes(m[1])) {
      if (seen.has(m[1])) continue // a doubled block is shown once
      seen.add(m[1])
      const v = (blocks[m[1] as BlockKey] ?? '').trim()
      if (v) out.push(v)
      else out.push('\u0000') // removed line: its blank neighbours are tidied below
      continue
    }
    out.push(fillPlaceholders(line, vals))
  }
  return tidyGreeting(out.join('\n')
    .replace(/\n?\u0000\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim())
}

export const renderSubject = (subject: string, values: TemplateValues) => fillPlaceholders(subject, values).replace(/\s+/g, ' ').trim()

/** The company's text as stored for one language (null = CamperFlow's text). */
export interface StoredTemplate { subject: string | null; body: string | null }

/** For translation: blocks as {block_x} (the translator keeps curly-brace words), and back. */
export const protectBlocks = (s: string) => s.replace(/\[\[([a-z_]+)\]\]/g, '{block_$1}')
export const restoreBlocks = (s: string) => s.replace(/\{block_([a-z_]+)\}/g, '[[$1]]')

/** A guest e-mail as CamperFlow writes it, with its placeholders and locked blocks (211). */
export interface EmailParts { key: TemplateKey; subject: string; body: string; values: TemplateValues; blocks: BlockValues; locale?: string | null }
/** The company's own wording for the guest's language: whole subject/body (211), or the older
 *  own paragraph (203), which goes after the opening lines of CamperFlow's text. */
export interface OwnTemplate { subject?: string | null; body?: string | null; text?: string | null }

export function defaultBodyWithOwn(body: string, own?: string | null): string {
  const extra = own?.trim()
  if (!extra) return body
  const parts = body.split('\n\n')
  const at = parts.length >= 3 ? 2 : Math.max(0, parts.length - 1)
  return [...parts.slice(0, at), extra, ...parts.slice(at)].join('\n\n')
}

export function renderParts(p: EmailParts, own?: OwnTemplate): { subject: string; text: string } {
  const body = own?.body?.trim() ? own.body : defaultBodyWithOwn(p.body, own?.text)
  const subject = own?.subject?.trim() ? own.subject : p.subject
  // 216: the greeting's name in the guest's language, unless the caller gave one.
  const values: TemplateValues = { ...p.values, greeting_name: p.values.greeting_name ?? greetingName(p.locale, p.values.customer_name) }
  return { subject: renderSubject(subject, values), text: renderBody(p.key, body, values, p.blocks) }
}
