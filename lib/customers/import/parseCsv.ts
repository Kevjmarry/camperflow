// RFC 4180 CSV parser for the customer import: comma or tab delimiter (picked from the header),
// quoted fields with commas, doubled quotes and line breaks inside quotes. A UTF-8 BOM is dropped.
// Returns one object per data row keyed by the trimmed header; fully empty rows are left out.

export function parseCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  const src = text.replace(/^﻿/, '')
  const firstLineEnd = src.search(/\r?\n/)
  const headerLine = firstLineEnd === -1 ? src : src.slice(0, firstLineEnd)
  const delimiter = headerLine.includes('\t') && !headerLine.includes(',') ? '\t'
    : headerLine.split('\t').length > headerLine.split(',').length ? '\t' : ','

  const records: string[][] = []
  let field = ''
  let record: string[] = []
  let inQuotes = false
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (inQuotes) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else inQuotes = false
      } else field += c
      continue
    }
    if (c === '"' && field.trim() === '') { field = ''; inQuotes = true }
    else if (c === delimiter) { record.push(field); field = '' }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++
      record.push(field); field = ''
      records.push(record); record = []
    } else field += c
  }
  if (field !== '' || record.length) { record.push(field); records.push(record) }

  const nonEmpty = records.filter((r) => r.some((v) => v.trim() !== ''))
  if (!nonEmpty.length) return { headers: [], rows: [] }
  const headers = nonEmpty[0].map((h) => h.trim())
  const rows = nonEmpty.slice(1).map((r) => {
    const o: Record<string, string> = {}
    headers.forEach((h, i) => { if (h) o[h] = r[i] ?? '' })
    return o
  })
  return { headers, rows }
}
