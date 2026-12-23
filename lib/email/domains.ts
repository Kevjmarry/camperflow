import { Resend } from 'resend'

// Company sending domains in Resend (migration 217). Uses RESEND_ADMIN_API_KEY (a Resend key that
// may manage domains; the normal RESEND_API_KEY may only send). With EMAIL_DRY_RUN=1 (Vercel
// Preview) nothing reaches Resend: creating gives sample records and checking says "verified",
// so e2e runs exercise the same screens without touching real DNS.

export type SenderStatus = 'pending' | 'verified' | 'failed'
export interface SenderRecord { type: string; name: string; value: string; priority: number | null; status: string }
export interface DomainState { id: string; status: SenderStatus; records: SenderRecord[] }

const dryRun = () => process.env.EMAIL_DRY_RUN === '1'

function client(): Resend {
  const key = process.env.RESEND_ADMIN_API_KEY || process.env.RESEND_API_KEY
  if (!key) throw new Error('no_resend_key')
  return new Resend(key)
}

const mapStatus = (s: string | undefined): SenderStatus =>
  s === 'verified' ? 'verified' : s === 'failed' || s === 'partially_failed' ? 'failed' : 'pending'

type RawRecord = { type?: string; name?: string; value?: string; priority?: number; status?: string }
const mapRecords = (records: RawRecord[] | undefined): SenderRecord[] =>
  (records ?? []).map((r) => ({
    type: String(r.type ?? ''), name: String(r.name ?? ''), value: String(r.value ?? ''),
    priority: typeof r.priority === 'number' ? r.priority : null, status: String(r.status ?? ''),
  }))

const sampleRecords = (domain: string): SenderRecord[] => [
  { type: 'MX', name: 'send', value: 'feedback-smtp.eu-west-1.amazonses.com', priority: 10, status: 'not_started' },
  { type: 'TXT', name: 'send', value: 'v=spf1 include:amazonses.com ~all', priority: null, status: 'not_started' },
  { type: 'TXT', name: 'resend._domainkey', value: `p=SAMPLE-${domain}`, priority: null, status: 'not_started' },
]

/** CamperFlow's own sending domain: never offered to a company. */
export function platformDomain(): string {
  const from = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'
  return (from.replace(/^.*<|>.*$/g, '').split('@')[1] ?? 'camperflow.io').toLowerCase()
}

async function get(id: string): Promise<DomainState> {
  const r = await client().domains.get(id)
  if (r.error || !r.data) throw new Error(r.error?.message || 'resend_get_failed')
  const d = r.data as unknown as { id: string; status?: string; records?: RawRecord[] }
  return { id: d.id, status: mapStatus(d.status), records: mapRecords(d.records) }
}

/** Domains added by hand in the Resend dashboard that a company may link (RESEND_LINKABLE_DOMAINS,
 *  comma-separated, e.g. "epicvans.sk"). Any other domain already in Resend is refused: it may
 *  belong to someone else. */
const linkable = (domain: string) =>
  (process.env.RESEND_LINKABLE_DOMAINS ?? '').split(',').map((d) => d.trim().toLowerCase()).filter(Boolean).includes(domain)

/** Creates the domain in Resend, or links it when it was added there by hand and is linkable. */
export async function createOrLinkDomain(domain: string): Promise<DomainState> {
  if (dryRun()) return { id: `dry-run-${domain}`, status: 'pending', records: sampleRecords(domain) }
  const resend = client()
  const list = await resend.domains.list()
  const found = (list.data as unknown as { data?: { id: string; name: string }[] } | null)?.data?.find((d) => d.name === domain)
  if (found) {
    if (!linkable(domain)) throw new Error('domain_in_resend')
    return get(found.id)
  }
  const r = await resend.domains.create({ name: domain })
  if (r.error || !r.data) throw new Error(r.error?.message || 'resend_create_failed')
  const d = r.data as unknown as { id: string; status?: string; records?: RawRecord[] }
  return { id: d.id, status: mapStatus(d.status), records: mapRecords(d.records) }
}

/** Removes a company's domain from Resend (sender removed or moved to another domain). */
export async function removeDomain(id: string | null): Promise<void> {
  if (!id || dryRun()) return
  const r = await client().domains.remove(id)
  if (r.error) throw new Error(r.error.message || 'resend_remove_failed')
}

/** Asks Resend to check the DNS records now, then reads the result. */
export async function checkDomain(id: string): Promise<DomainState> {
  if (dryRun()) {
    const domain = id.replace(/^dry-run-/, '')
    return { id, status: 'verified', records: sampleRecords(domain).map((r) => ({ ...r, status: 'verified' })) }
  }
  await client().domains.verify(id).catch(() => null)
  return get(id)
}
