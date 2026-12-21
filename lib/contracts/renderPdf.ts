import fontkit from '@pdf-lib/fontkit'
import { readFile } from 'fs/promises'
import path from 'path'
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import { TABLE_KEYS, applyConditions, parseTemplate, type Block, type Token } from './template'
import { NOT_APPLICABLE, type ContractValues } from './fields'

// Digital contracts (migrations 107/108): renders a contract template with its values into an A4 PDF.
// Server only (reads the Noto Sans fonts from public/fonts, like the evidence PDF).

const PAGE_W = 595
const PAGE_H = 842
const MARGIN = 42
const FOOTER = 24
const CONTENT_W = PAGE_W - MARGIN * 2
const SIZE = 9
const LINE = 12.5
const CELL_PAD = 4
const BOX = 8
const SIG_H = 44
const TEXT = rgb(0.1, 0.1, 0.1)
const MUTED = rgb(0.45, 0.45, 0.45)
const BORDER = rgb(0.7, 0.7, 0.7)
const BLANK = '……………………'

export interface RenderInput {
  body: string
  values: ContractValues
  /** Shown in every page footer, e.g. "Contract BK-… · template v3". */
  footer: string
  /** PNG bytes of the drawn signatures, when signed. */
  signatures?: { renter?: Uint8Array; staff?: Uint8Array }
  /** A final page with the signing evidence (migration 109): label → value rows. */
  audit?: { title: string; rows: [string, string][] }
  /** Makes the output byte-for-byte repeatable (dates set to this, fixed font names), so the
   *  server can re-create the exact PDF the renter was shown and compare its SHA-256. */
  fixedDate?: Date
}

type Piece =
  | { kind: 'word'; text: string; bold: boolean }
  | { kind: 'space'; n: number }
  | { kind: 'box'; checked: boolean }
  | { kind: 'sig'; who: 'renter' | 'staff' }

type Placed = { piece: Piece; x: number; w: number }
type Line = { items: Placed[]; height: number; width: number }

interface Ctx {
  doc: PDFDocument
  page: PDFPage
  y: number
  regular: PDFFont
  bold: PDFFont
  sigs: { renter?: PDFImage; staff?: PDFImage }
}

function pieces(tokens: Token[], values: ContractValues, boldText: boolean): Piece[] {
  const out: Piece[] = []
  const words = (text: string, bold: boolean) => {
    text.split(/(\s+)/).forEach((part) => {
      if (part === '') return
      if (/^\s+$/.test(part)) out.push({ kind: 'space', n: part.length >= 3 ? part.length : 1 }) // wide gaps stay wide
      else out.push({ kind: 'word', text: part, bold })
    })
  }
  for (const t of tokens) {
    if (t.kind === 'text') words(t.text, boldText)
    else if (t.kind === 'box') out.push({ kind: 'box', checked: t.negate ? values[t.key] === false : values[t.key] === true })
    else if (t.kind === 'signature') out.push({ kind: 'sig', who: t.who })
    else {
      const v = values[t.key]
      // No value yet: the template's default ({{ask.x|default}}), else a dotted blank.
      const text = typeof v === 'string' ? v.trim() : v === undefined ? (t.def ?? '') : ''
      words(text || BLANK, text !== '')
    }
  }
  return out
}

function width(p: Piece, ctx: Ctx, size: number): number {
  if (p.kind === 'word') return (p.bold ? ctx.bold : ctx.regular).widthOfTextAtSize(p.text, size)
  if (p.kind === 'space') return ctx.regular.widthOfTextAtSize(' ', size) * p.n
  if (p.kind === 'box') return BOX + 2
  return 150
}

/** Splits pieces into lines that fit maxW; a signature takes a line of its own. */
function layout(list: Piece[], ctx: Ctx, maxW: number, size: number, lineH: number): Line[] {
  const lines: Line[] = []
  let cur: Line = { items: [], height: lineH, width: 0 }
  const push = () => {
    while (cur.items.length && cur.items[cur.items.length - 1].piece.kind === 'space') {
      cur.width -= cur.items.pop()!.w
    }
    lines.push(cur)
    cur = { items: [], height: lineH, width: 0 }
  }
  for (const p of list) {
    if (p.kind === 'sig') {
      if (cur.items.length) push()
      cur.items.push({ piece: p, x: 0, w: Math.min(150, maxW) })
      cur.height = SIG_H
      cur.width = Math.min(150, maxW)
      push()
      continue
    }
    let w = width(p, ctx, size)
    if (p.kind === 'space' && cur.items.length === 0) continue
    if (cur.width + w > maxW && cur.items.length) push()
    if (p.kind === 'space' && cur.items.length === 0) continue
    // A single word wider than the line: shrink-to-fit by hard splitting.
    if (p.kind === 'word' && w > maxW) {
      let rest = p.text
      while (rest) {
        let n = rest.length
        const font = p.bold ? ctx.bold : ctx.regular
        while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > maxW - cur.width) n--
        const part = rest.slice(0, n)
        w = font.widthOfTextAtSize(part, size)
        cur.items.push({ piece: { ...p, text: part }, x: cur.width, w })
        cur.width += w
        rest = rest.slice(n)
        if (rest) push()
      }
      continue
    }
    cur.items.push({ piece: p, x: cur.width, w })
    cur.width += w
  }
  if (cur.items.length) push()
  return lines
}

function newPage(ctx: Ctx) {
  ctx.page = ctx.doc.addPage([PAGE_W, PAGE_H])
  ctx.y = PAGE_H - MARGIN
}

function ensure(ctx: Ctx, h: number) {
  if (ctx.y - h < MARGIN + FOOTER) newPage(ctx)
}

function drawLine(ctx: Ctx, line: Line, x0: number, top: number, size: number) {
  const baseline = top - (line.height === SIG_H ? 0 : line.height - (line.height - size) / 2 - 1)
  for (const it of line.items) {
    const p = it.piece
    if (p.kind === 'word') {
      ctx.page.drawText(p.text, { x: x0 + it.x, y: baseline, size, font: p.bold ? ctx.bold : ctx.regular, color: TEXT })
    } else if (p.kind === 'box') {
      const bx = x0 + it.x + 1
      const by = baseline - 1
      ctx.page.drawRectangle({ x: bx, y: by, width: BOX, height: BOX, borderColor: TEXT, borderWidth: 0.7 })
      if (p.checked) {
        ctx.page.drawLine({ start: { x: bx + 1.5, y: by + 1.5 }, end: { x: bx + BOX - 1.5, y: by + BOX - 1.5 }, thickness: 1, color: TEXT })
        ctx.page.drawLine({ start: { x: bx + 1.5, y: by + BOX - 1.5 }, end: { x: bx + BOX - 1.5, y: by + 1.5 }, thickness: 1, color: TEXT })
      }
    } else if (p.kind === 'sig') {
      const img = ctx.sigs[p.who]
      const bottom = top - SIG_H + 4
      if (img) {
        const scale = Math.min(it.w / img.width, (SIG_H - 6) / img.height)
        ctx.page.drawImage(img, { x: x0 + it.x, y: bottom, width: img.width * scale, height: img.height * scale })
      }
      ctx.page.drawLine({ start: { x: x0 + it.x, y: bottom }, end: { x: x0 + it.x + it.w, y: bottom }, thickness: 0.5, color: MUTED })
    }
  }
}

function drawFlow(ctx: Ctx, list: Piece[], opts: { size: number; lineH: number; center?: boolean; before?: number; after?: number }) {
  const lines = layout(list, ctx, CONTENT_W, opts.size, opts.lineH)
  ctx.y -= opts.before ?? 0
  for (const line of lines) {
    ensure(ctx, line.height)
    const x = opts.center ? MARGIN + (CONTENT_W - line.width) / 2 : MARGIN
    drawLine(ctx, line, x, ctx.y, opts.size)
    ctx.y -= line.height
  }
  ctx.y -= opts.after ?? 0
}

type TableRow = { laid: Line[][]; spans: number[]; h: number }

function measureTable(ctx: Ctx, rows: Token[][][], values: ContractValues): { rows: TableRow[]; colW: number; h: number } {
  const cols = Math.max(...rows.map((r) => r.length))
  const colW = CONTENT_W / cols
  const out = rows.map((cells, ri) => {
    const spans = cells.map((_, i) => (i === cells.length - 1 ? cols - i : 1))
    const laid = cells.map((cell, i) => layout(pieces(cell, values, ri === 0 && rows.length > 1 && isHeaderRow(rows[0])), ctx, colW * spans[i] - CELL_PAD * 2, SIZE, LINE))
    const h = Math.max(...laid.map((ls) => ls.reduce((a, l) => a + l.height, 0))) + CELL_PAD * 2
    return { laid, spans, h }
  })
  return { rows: out, colW, h: out.reduce((a, r) => a + r.h, 0) + 6 }
}

function drawTable(ctx: Ctx, rows: Token[][][], values: ContractValues) {
  const t = measureTable(ctx, rows, values)
  // Keep a table on one page when it fits on one.
  if (t.h <= PAGE_H - MARGIN * 2 - FOOTER) ensure(ctx, t.h)
  const colW = t.colW
  ctx.y -= 2
  t.rows.forEach(({ laid, spans, h }) => {
    ensure(ctx, h)
    let x = MARGIN
    laid.forEach((lines, i) => {
      const w = colW * spans[i]
      ctx.page.drawRectangle({ x, y: ctx.y - h, width: w, height: h, borderColor: BORDER, borderWidth: 0.5 })
      let top = ctx.y - CELL_PAD
      for (const line of lines) {
        drawLine(ctx, line, x + CELL_PAD, top, SIZE)
        top -= line.height
      }
      x += w
    })
    ctx.y -= h
  })
  ctx.y -= 4
}

/** A one-line numbered sub-heading ("5.5 Najvyššia povolená rýchlosť") or a line ending in ":"
 *  introduces what follows, so it is kept on the same page as it. */
function isLeadIn(tokens: Token[], lines: number): boolean {
  if (lines !== 1) return false
  const text = tokens.map((t) => (t.kind === 'text' ? t.text : 'x')).join('').trim()
  return text.endsWith(':') || (/^\d+(\.\d+)+\s+\S/.test(text) && !/[.!?]$/.test(text))
}

/** A first row written in capitals (e.g. "| PRENAJÍMATEĽ | NÁJOMCA |") is drawn bold. */
function isHeaderRow(row: Token[][]): boolean {
  const text = row.flat().map((t) => (t.kind === 'text' ? t.text : '')).join('')
  return text.trim() !== '' && text === text.toUpperCase() && /\p{L}/u.test(text)
}

export async function renderContractPdf(input: RenderInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const fontsDir = path.join(process.cwd(), 'public', 'fonts')
  const [regularBytes, boldBytes] = await Promise.all([
    readFile(path.join(fontsDir, 'NotoSans-Regular.ttf')),
    readFile(path.join(fontsDir, 'NotoSans-Bold.ttf')),
  ])
  const ctx: Ctx = {
    doc,
    page: doc.addPage([PAGE_W, PAGE_H]),
    y: PAGE_H - MARGIN,
    // Fixed names: pdf-lib otherwise adds a random suffix, and the bytes would differ per render.
    regular: await doc.embedFont(regularBytes, { subset: true, customName: 'NotoSans-Regular' }),
    bold: await doc.embedFont(boldBytes, { subset: true, customName: 'NotoSans-Bold' }),
    sigs: {},
  }
  if (input.signatures?.renter) ctx.sigs.renter = await doc.embedPng(input.signatures.renter)
  if (input.signatures?.staff) ctx.sigs.staff = await doc.embedPng(input.signatures.staff)

  // {{extras.table}} alone on a line becomes a table of everything booked (name · qty · amount).
  const blocks: Block[] = parseTemplate(applyConditions(input.body, input.values)).map((b) => {
    if (b.kind !== 'paragraph' || b.tokens.length !== 1 || b.tokens[0].kind !== 'field' || !TABLE_KEYS.includes(b.tokens[0].key)) return b
    const raw = input.values[b.tokens[0].key]
    const lines = typeof raw === 'string' && raw.trim() ? raw.split('\n') : [NOT_APPLICABLE]
    return { kind: 'table', rows: lines.map((l) => l.split('\t').map((c) => [{ kind: 'text', text: c } as Token])) }
  })
  const pageRoom = PAGE_H - MARGIN * 2 - FOOTER
  // Height of what must stay with a heading or lead-in line: a whole table (when it fits on a
  // page) or the first two lines of a paragraph.
  const nextNeed = (i: number): number => {
    let j = i + 1
    while (blocks[j]?.kind === 'gap') j++
    const b = blocks[j]
    if (!b) return 0
    if (b.kind === 'table') {
      const h = measureTable(ctx, b.rows, input.values).h
      return h <= pageRoom * 0.6 ? h : LINE * 3
    }
    if (b.kind === 'paragraph') {
      const n = layout(pieces(b.tokens, input.values, false), ctx, CONTENT_W, SIZE, LINE).length
      // A lead-in line brings what it introduces along (heading → "3.1 …" → table).
      return isLeadIn(b.tokens, n) ? LINE + nextNeed(j) : Math.min(n, 2) * LINE
    }
    return LINE * 2
  }

  let first = true
  blocks.forEach((block, i) => {
    if (block.kind === 'gap') { ctx.y -= LINE / 2; return }
    if (block.kind === 'table') { drawTable(ctx, block.rows, input.values); return }
    if (block.kind === 'title') {
      drawFlow(ctx, pieces(block.tokens, input.values, true), { size: 14, lineH: 18, center: true, after: first ? 2 : 0 })
    } else if (block.kind === 'heading') {
      ensure(ctx, 6 + 14 + 2 + nextNeed(i))
      drawFlow(ctx, pieces(block.tokens, input.values, true), { size: 10.5, lineH: 14, before: 6, after: 2 })
    } else {
      const list = pieces(block.tokens, input.values, false)
      if (isLeadIn(block.tokens, layout(list, ctx, CONTENT_W, SIZE, LINE).length)) ensure(ctx, LINE + nextNeed(i))
      drawFlow(ctx, list, { size: SIZE, lineH: LINE })
    }
    first = false
  })

  if (input.audit) {
    newPage(ctx)
    drawFlow(ctx, [{ kind: 'word', text: input.audit.title, bold: true }], { size: 12, lineH: 16, after: 4 })
    drawTable(ctx, input.audit.rows.map(([k, v]) => [[{ kind: 'text', text: k }], [{ kind: 'text', text: v }]]), input.values)
  }

  const pages = doc.getPages()
  pages.forEach((page, i) => {
    const text = `${input.footer} · ${i + 1} / ${pages.length}`
    page.drawText(text, { x: MARGIN, y: MARGIN / 2, size: 7, font: ctx.regular, color: MUTED })
  })
  doc.setCreator('CamperFlow')
  doc.setProducer('CamperFlow')
  if (input.fixedDate) {
    doc.setCreationDate(input.fixedDate)
    doc.setModificationDate(input.fixedDate)
  }
  return doc.save()
}
