// Guest messages, whole-e-mail editor (Kevin, 2026-12-22; migration 211). A company can rewrite a
// whole guest e-mail (subject + body) per language. Facts the guest must get (booking details,
// the 48-hour hold, the T&C note, a staff note, the check-in link) are locked blocks: a line
// holding only [[details]] etc. They can be moved, not removed; a stored text missing one still
// gets it at the end, so a guest never misses them. Plain module: used by the senders, the
// preview and the editor in the browser.

export type TemplateKey = 'request_received' | 'request_approved' | 'request_declined'
export type BlockKey = 'details' | 'hold' | 'terms' | 'note' | 'checkin'

export const TEMPLATE_KEYS: readonly TemplateKey[] = ['request_received', 'request_approved', 'request_declined']
export const isTemplateKey = (k: string): k is TemplateKey => (TEMPLATE_KEYS as readonly string[]).includes(k)

/** The locked blocks of each e-mail, in their default order. */
export const TEMPLATE_BLOCKS: Record<TemplateKey, readonly BlockKey[]> = {
  request_received: ['details', 'hold', 'terms'],
  request_approved: ['details', 'note', 'checkin'],
  request_declined: ['note'],
}

export const SUBJECT_MAX = 200
/** One translation request takes texts up to 2,000 characters. */
export const BODY_MAX = 2000

export const TEMPLATE_PLACEHOLDERS = ['customer_name', 'company_name', 'vehicle_name', 'pickup_date', 'return_date', 'booking_code'] as const
export type TemplateValues = Partial<Record<typeof TEMPLATE_PLACEHOLDERS[number], string | null>>
export type BlockValues = Partial<Record<BlockKey, string | null>>

export const blockToken = (b: BlockKey) => `[[${b}]]`
const TOKEN_LINE = /^\s*\[\[([a-z]+)\]\]\s*$/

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

export function fillPlaceholders(s: string, values: TemplateValues): string {
  return s.replace(/\{(customer_name|company_name|vehicle_name|pickup_date|return_date|booking_code)\}/g, (_, k: keyof TemplateValues) => values[k] ?? '')
}

/** The e-mail text from a template: placeholders filled, each block line replaced by its text
 *  (an empty block takes its line away), missing blocks added at the end. */
export function renderBody(key: TemplateKey, body: string, values: TemplateValues, blocks: BlockValues): string {
  const { missing } = blockProblems(key, body)
  const src = missing.length ? `${body.trimEnd()}\n\n${missing.map(blockToken).join('\n\n')}` : body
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
    out.push(fillPlaceholders(line, values))
  }
  return out.join('\n')
    .replace(/\n?\u0000\n?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export const renderSubject = (subject: string, values: TemplateValues) => fillPlaceholders(subject, values).replace(/\s+/g, ' ').trim()

/** The company's text as stored for one language (null = CamperFlow's text). */
export interface StoredTemplate { subject: string | null; body: string | null }

/** For translation: blocks as {block_x} (the translator keeps curly-brace words), and back. */
export const protectBlocks = (s: string) => s.replace(/\[\[([a-z]+)\]\]/g, '{block_$1}')
export const restoreBlocks = (s: string) => s.replace(/\{block_([a-z]+)\}/g, '[[$1]]')
