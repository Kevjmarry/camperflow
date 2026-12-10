import { randomUUID } from 'crypto'
import { Resend } from 'resend'

// The e-mail client for every route that sends mail (Resend). With EMAIL_DRY_RUN=1 (set on
// Vercel *Preview* only) nothing is sent: the send is logged and answered like a successful one
// with a "dry-run-…" id, so e2e runs on previews exercise the same code without using up the
// Resend quota. Production (no EMAIL_DRY_RUN) sends as before, except to reserved test domains.

type Send = Resend['emails']['send']
export interface EmailClient { emails: { send: Send } }

export function emailClient(): EmailClient {
  if (process.env.EMAIL_DRY_RUN === '1') {
    const send = (async (payload: Parameters<Send>[0]) => {
      console.log('[email dry-run]', { to: payload.to, subject: payload.subject })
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
