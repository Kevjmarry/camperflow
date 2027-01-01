import { createHash } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { ContractValues } from './fields'
import { renderContractPdf } from './renderPdf'
import { staffBookings } from '@/lib/supabase/staffBookings'

// Digital contracts (migration 109): shared steps of tablet signing. Server only.
// Everything runs with the staff member's own session, so RLS limits it to their own company.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_VALUES = 20_000

export const isUuid = (s: string) => UUID_RE.test(s)
export const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Contract values from the tablet: a flat object of strings and booleans, ≤ 20 000 characters. */
export function parseValues(raw: unknown): ContractValues | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: ContractValues = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (k.length > 100) return null
    if (typeof v === 'string') out[k] = v.slice(0, 2000)
    else if (typeof v === 'boolean') out[k] = v
    else return null
  }
  return JSON.stringify(out).length <= MAX_VALUES ? out : null
}

export interface SigningContract {
  id: string
  companyId: string
  bookingId: string
  bookingNumber: string
  status: 'draft' | 'signed' | 'void'
  variant: 'individual' | 'company'
  locale: string
  createdAt: Date
  templateBody: string
  templateTitle: string
  templateVersion: number
}

/** The contract with its template, or null when it isn't in the staff member's company. */
export async function loadContract(supabase: SupabaseClient, id: string): Promise<SigningContract | null> {
  const { data: c } = await supabase
    .from('contracts')
    .select('id, company_id, booking_id, status, variant, locale, created_at, legal_document_id')
    .eq('id', id)
    .maybeSingle()
  if (!c) return null
  const [{ data: doc }, { data: booking }] = await Promise.all([
    supabase.from('legal_documents').select('title, version, template_body').eq('id', c.legal_document_id).eq('company_id', c.company_id).maybeSingle(),
    staffBookings(supabase).select('booking_number').eq('id', c.booking_id).eq('company_id', c.company_id).maybeSingle(),
  ])
  if (!doc?.template_body || !booking) return null
  return {
    id: c.id, companyId: c.company_id, bookingId: c.booking_id, bookingNumber: booking.booking_number,
    status: c.status, variant: c.variant, locale: c.locale, createdAt: new Date(c.created_at),
    templateBody: doc.template_body, templateTitle: doc.title, templateVersion: doc.version,
  }
}

export const contractFooter = (c: SigningContract) => `${c.bookingNumber} · ${c.templateTitle} v${c.templateVersion}`

/** The exact PDF the renter is shown before signing. Repeatable: the same values always give the
 *  same bytes (dates fixed to the contract's creation), so the hash proves what was shown. */
export function renderPresign(c: SigningContract, values: ContractValues): Promise<Uint8Array> {
  return renderContractPdf({ body: c.templateBody, values, footer: contractFooter(c), fixedDate: c.createdAt })
}

/** A drawn signature: a PNG data URL or base64, at most 300 kB. */
export function parseSignaturePng(raw: unknown): Uint8Array | null {
  if (typeof raw !== 'string') return null
  const b64 = raw.replace(/^data:image\/png;base64,/, '')
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length > 400_000) return null
  const bytes = new Uint8Array(Buffer.from(b64, 'base64'))
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  return bytes.length > 100 && png.every((b, i) => bytes[i] === b) ? bytes : null
}

export function clientInfo(headers: Headers): { ip: string | null; userAgent: string | null } {
  const ip = headers.get('x-forwarded-for')?.split(',')[0]?.trim() || headers.get('x-real-ip') || null
  return { ip: ip ? ip.slice(0, 100) : null, userAgent: headers.get('user-agent')?.slice(0, 500) || null }
}
