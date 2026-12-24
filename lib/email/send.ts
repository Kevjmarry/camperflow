import { randomUUID } from 'crypto'
import { Resend } from 'resend'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

// The e-mail client for every route that sends mail (Resend). With EMAIL_DRY_RUN=1 (set on
// Vercel *Preview* only) nothing is sent: the send is logged and answered like a successful one
// with a "dry-run-…" id, so e2e runs on previews exercise the same code without using up the
// Resend quota. Production (no EMAIL_DRY_RUN) sends as before, except to reserved test domains.

type Send = Resend['emails']['send']
export interface EmailClient { emails: { send: Send } }

// Company sender (migration 217): pass the company's id and, once the company has verified its own
// domain, e-mails go out from its address (e.g. info@epicvans.sk) instead of CamperFlow's, with the
// same display name. Only CamperFlow's address is swapped. If Resend refuses the company address
// (e.g. the domain was removed), the e-mail is sent again from CamperFlow's address.
export async function companySenderAddress(companyId: string): Promise<string | null> {
  try {
    const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, { auth: { persistSession: false } })
    const { data } = await supabase.rpc('company_email_sender', { p_company_id: companyId })
    return typeof data === 'string' && data.includes('@') ? data : null
  } catch { return null }
}

const PLATFORM_FROM = () => (process.env.EMAIL_FROM ?? 'noreply@camperflow.io').replace(/^.*<|>.*$/g, '').trim().toLowerCase()

/** The "from" with CamperFlow's address replaced by the company's (display name kept). */
export function withSender(from: string, address: string | null): string {
  if (!address) return from
  const m = from.match(/^(.*)<([^>]+)>\s*$/)
  const current = (m ? m[2] : from).trim().toLowerCase()
  if (current !== PLATFORM_FROM()) return from
  return m ? `${m[1]}<${address}>` : address
}

export function emailClient(companyId?: string | null): EmailClient {
  const base = baseClient()
  if (!companyId) return base
  let sender: Promise<string | null> | null = null
  const send = (async (payload: Parameters<Send>[0]) => {
    sender ??= companySenderAddress(companyId)
    const from = withSender(payload.from ?? "", await sender)
    if (from === (payload.from ?? "")) return base.emails.send(payload)
    const r = await base.emails.send({ ...payload, from } as Parameters<Send>[0]).catch((e: unknown) => ({ data: null, error: e, headers: null }))
    if (!r.error) return r
    console.error('[email] company sender refused, sending from CamperFlow', { companyId, error: r.error })
    return base.emails.send(payload)
  }) as unknown as Send
  return { emails: { send } }
}

function baseClient(): EmailClient {
  if (process.env.EMAIL_DRY_RUN === '1') {
    const send = (async (payload: Parameters<Send>[0]) => {
      console.log('[email dry-run]', { from: payload.from, to: payload.to, subject: payload.subject })
      return { data: { id: `dry-run-${randomUUID()}` }, error: null, headers: null }
    }) as unknown as Send
    return { emails: { send } }
  }
  const real = new Resend(process.env.RESEND_API_KEY)
  const send = (async (payload: Parameters<Send>[0]) => {
    const to = deliverableRecipients(payload.to)
    if (!to.length) { // only reserved test addresses (e.g. the demo company's): nothing to deliver
      console.log('[email skipped: reserved test domain]', { subject: payload.subject })
      return { data: { id: `skipped-${randomUUID()}` }, error: null, headers: null }
    }
    return real.emails.send({ ...payload, to } as Parameters<Send>[0])
  }) as unknown as Send
  return { emails: { send } }
}

// Reserved test domains (RFC 2606/6761) never receive mail: sending there only bounces and hurts
// our sender reputation. Demo companies use them (e.g. info@alpine-campers.example).
const RESERVED = /@(?:[^@\s]+\.)?(?:example|test|invalid|localhost)$|@example\.(?:com|net|org)$/i

/** The recipients worth sending to: trimmed, without reserved test domains. */
export function deliverableRecipients(to: string | string[] | undefined | null): string[] {
  return (Array.isArray(to) ? to : to ? [to] : []).map((t) => t.trim()).filter((t) => t && !RESERVED.test(t))
}
