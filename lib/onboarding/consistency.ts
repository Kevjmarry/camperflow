// "Check my documents against my settings": compares what the company's own T&Cs and contract
// say with its CamperFlow settings. Pure functions (used by the API route and the page).

import type { ImportField, Suggestion } from '@/lib/onboarding/extractSettings'

export const CHECK_FIELDS = [
  'driver_min_age', 'driver_max_age', 'driver_min_licence_years',
  'pickup_time', 'dropoff_time', 'final_payment_due_days',
  'company_name', 'address', 'email', 'registration_id', 'vat_id',
] as const satisfies readonly ImportField[]
export type CheckField = (typeof CHECK_FIELDS)[number]

/** Where each field lives in CamperFlow (table, column). */
export const CHECK_COLUMNS: Record<CheckField, { table: 'companies' | 'company_settings'; column: string }> = {
  driver_min_age:           { table: 'company_settings', column: 'driver_min_age' },
  driver_max_age:           { table: 'company_settings', column: 'driver_max_age' },
  driver_min_licence_years: { table: 'company_settings', column: 'driver_min_licence_years' },
  pickup_time:              { table: 'company_settings', column: 'pickup_time' },
  dropoff_time:             { table: 'company_settings', column: 'dropoff_time' },
  final_payment_due_days:   { table: 'company_settings', column: 'final_payment_due_days' },
  company_name:             { table: 'companies', column: 'name' },
  address:                  { table: 'companies', column: 'address' },
  email:                    { table: 'companies', column: 'email' },
  registration_id:          { table: 'companies', column: 'registration_id' },
  vat_id:                   { table: 'companies', column: 'vat_id' },
}

export type DocSource = 'terms' | 'contract' | 'upload'
export interface DocValue { value: string | number; quote: string; file: string }
export type CheckStatus = 'mismatch' | 'not_set' | 'match' | 'not_mentioned'
export interface CheckRow {
  field: CheckField
  setting: string | number | null
  docs: Partial<Record<DocSource, DocValue>>
  status: CheckStatus
  /** The documents themselves give different values. */
  docsDisagree: boolean
}

/** Comparable form: times as HH:MM, numbers as numbers, ids without spaces, text squashed. */
export function normalize(field: CheckField, v: unknown): string | number | null {
  if (v === null || v === undefined || String(v).trim() === '') return null
  if (field === 'driver_min_age' || field === 'driver_max_age' || field === 'driver_min_licence_years' || field === 'final_payment_due_days') {
    const n = Number(v)
    return Number.isFinite(n) ? n : null
  }
  const s = String(v).trim()
  if (field === 'pickup_time' || field === 'dropoff_time') {
    const m = s.match(/^(\d{1,2})[:.](\d{2})/)
    return m ? `${m[1].padStart(2, '0')}:${m[2]}` : s
  }
  if (field === 'registration_id' || field === 'vat_id') return s.replace(/[\s.-]/g, '').toUpperCase()
  if (field === 'email') return s.toLowerCase()
  return s.toLowerCase().replace(/[.,;:]/g, ' ').replace(/\s+/g, ' ').trim()
}

/** One row per field, mismatches first. */
export function compareDocuments(
  settings: Partial<Record<CheckField, unknown>>,
  found: Partial<Record<DocSource, Suggestion[]>>,
): CheckRow[] {
  const order: Record<CheckStatus, number> = { mismatch: 0, not_set: 1, match: 2, not_mentioned: 3 }
  const rows = CHECK_FIELDS.map((field): CheckRow => {
    const docs: Partial<Record<DocSource, DocValue>> = {}
    for (const src of ['terms', 'contract', 'upload'] as DocSource[]) {
      const s = found[src]?.find((x) => x.field === field)
      if (s) docs[src] = { value: s.value, quote: s.quote, file: s.file }
    }
    const setting = normalize(field, settings[field])
    const values = Object.values(docs).map((d) => normalize(field, d!.value)).filter((x) => x !== null)
    const docsDisagree = new Set(values).size > 1
    let status: CheckStatus
    if (values.length === 0) status = 'not_mentioned'
    else if (setting === null) status = 'not_set'
    else status = values.every((x) => x === setting) ? 'match' : 'mismatch'
    return { field, setting: (settings[field] ?? null) as string | number | null, docs, status, docsDisagree }
  })
  return rows.sort((a, b) => (order[a.status] - order[b.status]) || (Number(b.docsDisagree) - Number(a.docsDisagree)))
}
