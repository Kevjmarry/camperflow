// Digital contracts (migrations 107/108): the template language. Company-neutral: every rental
// company writes its own contract with the same building blocks.
//
// A template is plain text, one block per line:
//   # Title            centred, large, bold
//   ## Heading         bold section heading
//   | a | b |          table row (consecutive rows form one table)
//   (empty line)       small gap
//   anything else      paragraph
// Inside any text:
//   {{field}}              a standard value from the booking, e.g. {{renter.full_name}}
//   {{extra.CODE.price}}   an extra / package / fee by the code the company gave it on the
//                          Pricing page (also .qty and .name); {{box:extra.CODE}} = ticked if booked
//   {{extras.table}}       on its own line: a table of everything booked
//   {{equipment.table}}    on its own line: the equipment handed over (name · unit / serial · parts)
//   {{ask.NAME}}           a question staff answer at handover; {{ask.NAME|default}} pre-fills it
//   {{box:KEY}}            tick box, ticked when KEY is yes; {{box:!KEY}} ticked when KEY is no
//   {{signature:renter}} / {{signature:staff}}   signature areas (both required)
//   {{if:KEY}}…{{else}}…{{end}}   (202) text shown when a yes/no value is yes (any tick-box key, also
//                          extra.CODE = booked, extra.CODE.available = could be booked on this van and
//                          these dates); {{if:!KEY}} when it is no; may be nested and span lines

export type Token =
  | { kind: 'text'; text: string }
  | { kind: 'field'; key: string; def?: string }
  | { kind: 'box'; key: string; negate: boolean }
  | { kind: 'signature'; who: 'renter' | 'staff' }

export type Block =
  | { kind: 'title'; tokens: Token[] }
  | { kind: 'heading'; tokens: Token[] }
  | { kind: 'paragraph'; tokens: Token[] }
  | { kind: 'gap' }
  | { kind: 'table'; rows: Token[][][] }

export const TEMPLATE_MIN = 100
export const TEMPLATE_MAX = 200_000
export const SIGNATURES = ['renter', 'staff'] as const
export const EXTRAS_TABLE = 'extras.table'
export const EQUIPMENT_TABLE = 'equipment.table'
/** Migration 200: every driver of the booking (no. · name · licence). */
export const DRIVERS_TABLE = 'drivers.all'
/** Keys that, alone on a line, become a table. */
export const TABLE_KEYS: readonly string[] = [EXTRAS_TABLE, EQUIPMENT_TABLE, DRIVERS_TABLE]

/** A company's own code for an extra / package / fee, and the name of an ask.* question. */
export const CODE_RE = /^[a-z][a-z0-9_]{0,29}$/

const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g

/** 202: {{if:KEY}} (group 1 = KEY, maybe with "!"), {{else}}, {{end}}. */
const COND_RE = /\{\{\s*(?:if:\s*([^{}]+?)|else|end)\s*\}\}/g

/** 202: keeps the text of each {{if:KEY}}…{{else}}…{{end}} that applies, from the innermost out.
 *  KEY is yes when its value is true; "!KEY" when it is not. Unpaired markers are left as they are
 *  (checkTemplate reports them before a template can be published). */
export function applyConditions(body: string, values: Record<string, unknown>): string {
  const INNER = /\{\{\s*if:\s*([^{}]+?)\s*\}\}((?:(?!\{\{\s*(?:if:|end\s*\}\}))[\s\S])*?)\{\{\s*end\s*\}\}/
  let out = body
  for (let guard = 0; guard < 500; guard++) {
    const m = INNER.exec(out)
    if (!m) break
    const raw = m[1].trim()
    const negate = raw.startsWith('!')
    const yes = values[raw.replace(/^!\s*/, '')] === true
    const [whenYes, whenNo = ''] = m[2].split(/\{\{\s*else\s*\}\}/)
    out = out.slice(0, m.index) + ((negate ? !yes : yes) ? whenYes : whenNo) + out.slice(m.index + m[0].length)
  }
  return out
}

export function tokenize(text: string): Token[] {
  const out: Token[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN_RE)) {
    if (m.index! > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    const raw = m[1]
    // 202: condition markers are not fields (applyConditions resolves them before rendering).
    if (raw.startsWith('if:') || raw === 'else' || raw === 'end') { last = m.index! + m[0].length; continue }
    if (raw.startsWith('box:')) {
      const k = raw.slice(4).trim()
      out.push({ kind: 'box', key: k.replace(/^!\s*/, ''), negate: k.startsWith('!') })
    } else if (raw === 'signature:renter' || raw === 'signature:staff') {
      out.push({ kind: 'signature', who: raw.slice(10) as 'renter' | 'staff' })
    } else {
      const bar = raw.indexOf('|')
      if (bar >= 0) out.push({ kind: 'field', key: raw.slice(0, bar).trim(), def: raw.slice(bar + 1).trim() })
      else out.push({ kind: 'field', key: raw })
    }
    last = m.index! + m[0].length
  }
  if (last < text.length) out.push({ kind: 'text', text: text.slice(last) })
  return out
}

export function parseTemplate(body: string): Block[] {
  const blocks: Block[] = []
  for (const rawLine of body.replace(/\r\n?/g, '\n').split('\n')) {
    const line = rawLine.trimEnd()
    if (line.trim() === '') { blocks.push({ kind: 'gap' }); continue }
    if (line.startsWith('|')) {
      const cells = line.replace(/^\|/, '').replace(/\|\s*$/, '').split('|').map((c) => tokenize(c.trim()))
      const prev = blocks[blocks.length - 1]
      if (prev?.kind === 'table') prev.rows.push(cells)
      else blocks.push({ kind: 'table', rows: [cells] })
      continue
    }
    if (line.startsWith('## ')) { blocks.push({ kind: 'heading', tokens: tokenize(line.slice(3).trim()) }); continue }
    if (line.startsWith('# ')) { blocks.push({ kind: 'title', tokens: tokenize(line.slice(2).trim()) }); continue }
    blocks.push({ kind: 'paragraph', tokens: tokenize(line.trim()) })
  }
  return blocks
}

/** Kinds of key a template can use. */
export type KeyKind =
  | { kind: 'standard' }
  | { kind: 'extra'; code: string; part: 'booked' | 'available' | 'price' | 'qty' | 'name' }
  | { kind: 'ask'; name: string }
  | { kind: 'extras_table' }
  | { kind: 'unknown' }

export function classifyKey(key: string, standard: readonly string[]): KeyKind {
  if (standard.includes(key)) return { kind: 'standard' }
  if (TABLE_KEYS.includes(key)) return { kind: 'extras_table' }
  const ex = /^extra\.([^.]+)(?:\.(price|qty|name|available))?$/.exec(key)
  if (ex && CODE_RE.test(ex[1])) return { kind: 'extra', code: ex[1], part: (ex[2] as 'price' | 'qty' | 'name' | 'available') ?? 'booked' }
  const ask = /^ask\.([^.]+)$/.exec(key)
  if (ask && CODE_RE.test(ask[1])) return { kind: 'ask', name: ask[1] }
  return { kind: 'unknown' }
}

export interface AskQuestion { name: string; type: 'text' | 'box'; def?: string }

/** The questions (ask.*) a template puts to staff at handover, in order of appearance. */
export function templateQuestions(body: string): AskQuestion[] {
  const out = new Map<string, AskQuestion>()
  for (const t of tokenize(body)) {
    if ((t.kind === 'field' || t.kind === 'box') && t.key.startsWith('ask.')) {
      const name = t.key.slice(4)
      if (!CODE_RE.test(name) || out.has(name)) continue
      out.set(name, { name, type: t.kind === 'box' ? 'box' : 'text', ...(t.kind === 'field' && t.def ? { def: t.def } : {}) })
    }
  }
  return [...out.values()]
}

export type TemplateProblem =
  | { code: 'length' }
  | { code: 'missing_signature'; key: string }
  | { code: 'unknown_field'; key: string }
  | { code: 'unknown_box'; key: string }
  | { code: 'unknown_extra'; key: string }
  | { code: 'unbalanced_if' }

/** Checks a template; an empty list means it can be published. `codes` = the company's extra codes
 *  (from the Pricing page); when given, extras with other codes are reported. */
export function checkTemplate(
  body: string,
  known: { fields: readonly string[]; boxes: readonly string[]; codes?: readonly string[] },
): TemplateProblem[] {
  const problems: TemplateProblem[] = []
  if (body.length < TEMPLATE_MIN || body.length > TEMPLATE_MAX) problems.push({ code: 'length' })
  // Exact spelling: publish_contract_template() looks for these literally.
  for (const s of SIGNATURES) if (!body.includes(`{{signature:${s}}}`)) problems.push({ code: 'missing_signature', key: s })
  const seen = new Set<string>()
  // 202: {{if:KEY}} / {{else}} / {{end}} must pair up; their keys are checked as tick boxes.
  let depth = 0
  let broken = false
  const elses: boolean[] = []
  for (const m of body.matchAll(COND_RE)) {
    if (m[1] !== undefined) { depth++; elses.push(false) }
    else if (m[0].includes('else')) { if (depth === 0 || elses[elses.length - 1]) broken = true; else elses[elses.length - 1] = true }
    else { if (depth === 0) broken = true; else { depth--; elses.pop() } }
  }
  if (broken || depth !== 0) problems.push({ code: 'unbalanced_if' })
  const condBoxes: Token[] = [...body.matchAll(COND_RE)].filter((m) => m[1] !== undefined)
    .map((m) => ({ kind: 'box', key: m[1].replace(/^!\s*/, '').trim(), negate: false }))
  for (const t of [...tokenize(body), ...condBoxes]) {
    if (t.kind !== 'field' && t.kind !== 'box') continue
    const id = `${t.kind}:${t.key}`
    if (seen.has(id)) continue
    seen.add(id)
    const k = classifyKey(t.key, t.kind === 'box' ? known.boxes : known.fields)
    const bad =
      k.kind === 'unknown'
      || (t.kind === 'box' && (k.kind === 'extras_table' || (k.kind === 'extra' && k.part !== 'booked' && k.part !== 'available')))
      || (t.kind === 'field' && k.kind === 'extra' && (k.part === 'booked' || k.part === 'available'))
    if (bad) { problems.push({ code: t.kind === 'box' ? 'unknown_box' : 'unknown_field', key: t.key }); continue }
    if (k.kind === 'extra' && known.codes && !known.codes.includes(k.code) && !seen.has(`code:${k.code}`)) {
      seen.add(`code:${k.code}`)
      problems.push({ code: 'unknown_extra', key: k.code })
    }
  }
  return problems
}
