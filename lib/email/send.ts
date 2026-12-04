import { randomUUID } from 'crypto'
import { Resend } from 'resend'

// The e-mail client for every route that sends mail (Resend). With EMAIL_DRY_RUN=1 (set on
// Vercel *Preview* only) nothing is sent: the send is logged and answered like a successful one
// with a "dry-run-…" id, so e2e runs on previews exercise the same code without using up the
// Resend quota. Production (no EMAIL_DRY_RUN) sends as before.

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
  return new Resend(process.env.RESEND_API_KEY)
}
