// Digital contracts (migration 107): the template language.
//
// A template is plain text, one block per line:
//   # Title            centred, large, bold
//   ## Heading         bold section heading
//   | a | b |          table row (consecutive rows form one table)
//   (empty line)       small gap
//   anything else      paragraph
// Inside any text:
//   {{field}}            value from the booking (e.g. {{renter.full_name}}); empty → dotted line
//   {{box:field}}        tick box, ticked when the value is true
//   {{signature:renter}} / {{signature:staff}}   signature area

export type Token =
  | { kind: 'text'; text: string }
  | { kind: 'field'; key: string }
  | { kind: 'box'; key: string }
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

const TOKEN_RE = /\{\{\s*([^{}]+?)\s*\}\}/g

export function tokenize(text: string): Token[] {
  const out: Token[] = []
  let last = 0
  for (const m of text.matchAll(TOKEN_RE)) {
    if (m.index! > last) out.push({ kind: 'text', text: text.slice(last, m.index) })
    const raw = m[1]
    if (raw.startsWith('box:')) out.push({ kind: 'box', key: raw.slice(4).trim() })
    else if (raw === 'signature:renter' || raw === 'signature:staff') out.push({ kind: 'signature', who: raw.slice(10) as 'renter' | 'staff' })
    else out.push({ kind: 'field', key: raw })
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

/** Every field, box and signature a template uses. */
export function templateKeys(body: string): { fields: string[]; boxes: string[]; signatures: string[] } {
  const fields = new Set<string>(), boxes = new Set<string>(), signatures = new Set<string>()
  for (const t of tokenize(body)) {
    if (t.kind === 'field') fields.add(t.key)
    else if (t.kind === 'box') boxes.add(t.key)
    else if (t.kind === 'signature') signatures.add(t.who)
  }
  return { fields: [...fields], boxes: [...boxes], signatures: [...signatures] }
}

export type TemplateProblem =
  | { code: 'length' }
  | { code: 'missing_signature'; key: string }
  | { code: 'unknown_field'; key: string }
  | { code: 'unknown_box'; key: string }

/** Checks a template against the known fields; an empty list means it can be published. */
export function checkTemplate(body: string, known: { fields: readonly string[]; boxes: readonly string[] }): TemplateProblem[] {
  const problems: TemplateProblem[] = []
  if (body.length < TEMPLATE_MIN || body.length > TEMPLATE_MAX) problems.push({ code: 'length' })
  const used = templateKeys(body)
  // Exact spelling: publish_contract_template() looks for these literally.
  for (const s of SIGNATURES) if (!body.includes(`{{signature:${s}}}`)) problems.push({ code: 'missing_signature', key: s })
  for (const f of used.fields) if (!known.fields.includes(f)) problems.push({ code: 'unknown_field', key: f })
  for (const b of used.boxes) if (!known.boxes.includes(b)) problems.push({ code: 'unknown_box', key: b })
  return problems
}
