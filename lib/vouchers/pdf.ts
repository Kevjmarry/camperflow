import fontkit from '@pdf-lib/fontkit'
import { readFile } from 'fs/promises'
import path from 'path'
import { PDFDocument, rgb, type PDFFont, type PDFImage } from 'pdf-lib'

// Gift vouchers (migration 181): one A4 page with the company name (and logo when it loads), the
// amount, the code, who it is for, the message, the expiry date and the company's voucher terms.
// Server only (Noto Sans from public/fonts, like the contract PDF).

const W = 595
const H = 842
const M = 56
const TEXT = rgb(0.1, 0.1, 0.1)
const MUTED = rgb(0.42, 0.42, 0.42)
const LINE_C = rgb(0.82, 0.82, 0.82)

export interface VoucherPdfInput {
  companyName: string
  logoUrl?: string | null
  accent?: string | null           // company primary colour, e.g. "#1d4ed8"
  labels: { title: string; for: string; from: string; code: string; validUntil: string; number: string; howTo: string; terms: string }
  amount: string                    // formatted, e.g. "€250.00"
  code: string
  number: string
  recipient?: string | null
  buyer: string
  message?: string | null
  validUntil: string                // formatted date
  howTo: string                     // "Quote the code when you book…"
  terms?: string | null
  contact?: string | null           // e-mail / phone / web line
}

function hexColor(hex: string | null | undefined) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim())
  if (!m) return rgb(0.12, 0.25, 0.55)
  const n = parseInt(m[1], 16)
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

function wrap(text: string, font: PDFFont, size: number, maxW: number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    let line = ''
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word
      if (font.widthOfTextAtSize(next, size) <= maxW) { line = next; continue }
      if (line) out.push(line)
      // A single word wider than the line is cut into pieces.
      let rest = word
      while (font.widthOfTextAtSize(rest, size) > maxW && rest.length > 1) {
        let n = rest.length
        while (n > 1 && font.widthOfTextAtSize(rest.slice(0, n), size) > maxW) n--
        out.push(rest.slice(0, n)); rest = rest.slice(n)
      }
      line = rest
    }
    out.push(line)
  }
  return out
}

async function loadLogo(doc: PDFDocument, url: string | null | undefined): Promise<PDFImage | null> {
  if (!url || !/^https:\/\//.test(url)) return null
  try {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 4000)
    const res = await fetch(url, { signal: ctrl.signal }).finally(() => clearTimeout(timer))
    if (!res.ok) return null
    const bytes = new Uint8Array(await res.arrayBuffer())
    if (bytes.length > 3_000_000) return null
    if (bytes[0] === 0x89 && bytes[1] === 0x50) return await doc.embedPng(bytes)
    if (bytes[0] === 0xff && bytes[1] === 0xd8) return await doc.embedJpg(bytes)
    return null
  } catch { return null }
}

export async function renderVoucherPdf(v: VoucherPdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  doc.registerFontkit(fontkit)
  const dir = path.join(process.cwd(), 'public', 'fonts')
  const [rb, bb] = await Promise.all([readFile(path.join(dir, 'NotoSans-Regular.ttf')), readFile(path.join(dir, 'NotoSans-Bold.ttf'))])
  const regular = await doc.embedFont(rb, { subset: true })
  const bold = await doc.embedFont(bb, { subset: true })
  const page = doc.addPage([W, H])
  const accent = hexColor(v.accent)
  const centre = (text: string, y: number, size: number, font: PDFFont, color = TEXT) =>
    page.drawText(text, { x: (W - font.widthOfTextAtSize(text, size)) / 2, y, size, font, color })

  // Frame and a coloured band at the top.
  page.drawRectangle({ x: M / 2, y: M / 2, width: W - M, height: H - M, borderColor: accent, borderWidth: 2 })
  page.drawRectangle({ x: M / 2, y: H - M / 2 - 10, width: W - M, height: 10, color: accent })

  let y = H - M - 30
  const logo = await loadLogo(doc, v.logoUrl)
  if (logo) {
    const s = Math.min(160 / logo.width, 60 / logo.height, 1)
    const w = logo.width * s, h = logo.height * s
    page.drawImage(logo, { x: (W - w) / 2, y: y - h + 20, width: w, height: h })
    y -= h + 12
  }
  centre(v.companyName, y, 16, bold); y -= 48
  centre(v.labels.title.toUpperCase(), y, 30, bold, accent); y -= 62
  centre(v.amount, y, 44, bold); y -= 50

  if (v.recipient) { centre(`${v.labels.for}: ${v.recipient}`, y, 14, regular); y -= 22 }
  centre(`${v.labels.from}: ${v.buyer}`, y, 12, regular, MUTED); y -= 30

  if (v.message) {
    for (const l of wrap(`“${v.message}”`, regular, 12, W - M * 3).slice(0, 8)) { centre(l, y, 12, regular); y -= 17 }
    y -= 14
  }

  // Code box.
  const boxW = 300, boxH = 70
  page.drawRectangle({ x: (W - boxW) / 2, y: y - boxH, width: boxW, height: boxH, borderColor: accent, borderWidth: 1.5, color: rgb(0.97, 0.97, 0.97) })
  centre(v.labels.code, y - 22, 10, regular, MUTED)
  centre(v.code, y - 54, 26, bold)
  y -= boxH + 26
  centre(`${v.labels.validUntil}: ${v.validUntil}`, y, 13, bold); y -= 18
  centre(`${v.labels.number}: ${v.number}`, y, 9, regular, MUTED); y -= 30

  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.7, color: LINE_C }); y -= 20
  for (const l of wrap(v.howTo, regular, 10, W - M * 2)) { page.drawText(l, { x: M, y, size: 10, font: regular, color: TEXT }); y -= 14 }
  if (v.terms) {
    y -= 8
    page.drawText(v.labels.terms, { x: M, y, size: 10, font: bold, color: TEXT }); y -= 14
    for (const l of wrap(v.terms, regular, 8.5, W - M * 2)) {
      if (y < M + 30) break
      page.drawText(l, { x: M, y, size: 8.5, font: regular, color: MUTED }); y -= 12
    }
  }
  if (v.contact) centre(v.contact, M + 6, 9, regular, MUTED)

  doc.setTitle(`${v.labels.title} ${v.number}`)
  doc.setCreator('CamperFlow')
  doc.setProducer('CamperFlow')
  return doc.save()
}
