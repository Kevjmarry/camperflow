import { NextRequest, NextResponse } from 'next/server'
import { createClient, createServiceClient } from '@/lib/supabase/server'
import { checkDomain, createOrLinkDomain, platformDomain, removeDomain, type DomainState } from '@/lib/email/domains'

// Company e-mail sender (migration 217). Managers type their own address (e.g. info@epicvans.sk);
// the server adds the domain in Resend, shows the DNS records and checks them on "Verify".
// Address and domain are written with the manager's own session (RLS + company_id). Only the
// result of Resend's check (status, records, Resend id) is written with the service-role key:
// approved by Kevin 2026-12-23 so that no company can mark a domain verified itself. The table's
// trigger keeps managers away from those columns, and a domain can belong to one company only.
// Moving to another domain or removing the sender also removes the old domain from Resend
// (service role deletes the row: managers can't delete it directly), so a domain a company gave
// up can't be picked up, already verified, by another company.

export const runtime = 'nodejs'

const ADDRESS_RE = /^[a-z0-9._%+-]+@([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)$/

type Row = { company_id: string; address: string; domain: string; status: string; resend_domain_id: string | null; records: unknown; verified_at: string | null }
const COLS = 'company_id, address, domain, status, resend_domain_id, records, verified_at'

async function manager() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }
  const [{ data: profile }, { data: canManage }] = await Promise.all([
    supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle(),
    supabase.rpc('current_staff_can_setup'), // 253: the e-mail sender is company set-up
  ])
  const companyId = profile?.company_id as string | undefined
  if (!companyId) return { error: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }
  return { supabase, companyId, canManage: canManage === true }
}

const view = (r: Row | null) => r && ({
  address: r.address, domain: r.domain, status: r.status, verifiedAt: r.verified_at,
  records: Array.isArray(r.records) ? r.records : [],
})

/** Removes the company's sender: its domain from Resend first, then the row (service role). */
async function removeSender(companyId: string, row: Row): Promise<void> {
  await removeDomain(row.resend_domain_id)
  const { error } = await createServiceClient().from('company_email_senders').delete().eq('company_id', companyId).eq('domain', row.domain)
  if (error) throw error
}

/** Writes Resend's answer for this company's row (service role, scoped to the company and domain). */
async function storeState(companyId: string, domain: string, s: DomainState): Promise<Row | null> {
  const { data } = await createServiceClient().from('company_email_senders')
    .update({
      status: s.status, resend_domain_id: s.id, records: s.records,
      verified_at: s.status === 'verified' ? new Date().toISOString() : null,
    })
    .eq('company_id', companyId).eq('domain', domain)
    .select(COLS).maybeSingle()
  return data as Row | null
}

export async function GET() {
  const m = await manager()
  if ('error' in m) return m.error
  const { data } = await m.supabase.from('company_email_senders').select(COLS).eq('company_id', m.companyId).maybeSingle()
  return NextResponse.json({ sender: view(data as Row | null), platformAddress: process.env.EMAIL_FROM?.replace(/^.*<|>.*$/g, '') ?? 'noreply@camperflow.io' })
}

export async function POST(request: NextRequest) {
  const m = await manager()
  if ('error' in m) return m.error
  if (!m.canManage) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const body = (await request.json().catch(() => ({}))) as { action?: unknown; address?: unknown }

  if (body.action === 'save') {
    const address = typeof body.address === 'string' ? body.address.trim().toLowerCase() : ''
    const match = address.match(ADDRESS_RE)
    if (!match || address.length > 254) return NextResponse.json({ error: 'invalid_address' }, { status: 400 })
    const domain = match[1]
    const own = platformDomain()
    if (domain === own || domain.endsWith(`.${own}`)) return NextResponse.json({ error: 'invalid_address' }, { status: 400 })

    const { data: found } = await m.supabase.from('company_email_senders').select(COLS).eq('company_id', m.companyId).maybeSingle()
    let existing = found as Row | null
    if (existing && existing.domain !== domain) {
      try { await removeSender(m.companyId, existing) } catch (e) {
        console.error('[email-sender] remove old domain failed', e)
        return NextResponse.json({ error: 'resend_failed' }, { status: 502 })
      }
      existing = null
    }
    const write = existing
      ? m.supabase.from('company_email_senders').update({ address, domain }).eq('company_id', m.companyId).select(COLS).maybeSingle()
      : m.supabase.from('company_email_senders').insert({ company_id: m.companyId, address, domain }).select(COLS).maybeSingle()
    const { data: saved, error } = await write
    if (error) {
      if (error.code === '23505') return NextResponse.json({ error: 'domain_taken' }, { status: 409 })
      console.error('[email-sender] save failed', error)
      return NextResponse.json({ error: 'save_failed' }, { status: 500 })
    }
    let row = saved as Row
    // Same domain, already set up in Resend: keep its state. Otherwise add / link it now.
    if (!row.resend_domain_id) {
      try {
        row = (await storeState(m.companyId, domain, await createOrLinkDomain(domain))) ?? row
      } catch (e) {
        // Already in Resend for someone else: give the domain back at once.
        if (e instanceof Error && e.message === 'domain_in_resend') {
          await createServiceClient().from('company_email_senders').delete().eq('company_id', m.companyId).eq('domain', domain)
          return NextResponse.json({ error: 'domain_taken' }, { status: 409 })
        }
        console.error('[email-sender] resend domain failed', e)
        return NextResponse.json({ sender: view(row), error: 'resend_failed' }, { status: 502 })
      }
    }
    return NextResponse.json({ sender: view(row) })
  }

  if (body.action === 'verify') {
    const { data } = await m.supabase.from('company_email_senders').select(COLS).eq('company_id', m.companyId).maybeSingle()
    const row = data as Row | null
    if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    try {
      const state = row.resend_domain_id ? await checkDomain(row.resend_domain_id) : await createOrLinkDomain(row.domain)
      return NextResponse.json({ sender: view((await storeState(m.companyId, row.domain, state)) ?? row) })
    } catch (e) {
      console.error('[email-sender] verify failed', e)
      return NextResponse.json({ sender: view(row), error: 'resend_failed' }, { status: 502 })
    }
  }

  return NextResponse.json({ error: 'invalid' }, { status: 400 })
}

// Back to CamperFlow's address: the domain is removed from Resend too.
export async function DELETE() {
  const m = await manager()
  if ('error' in m) return m.error
  if (!m.canManage) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const { data } = await m.supabase.from('company_email_senders').select(COLS).eq('company_id', m.companyId).maybeSingle()
  if (data) {
    try { await removeSender(m.companyId, data as Row) } catch (e) {
      console.error('[email-sender] remove failed', e)
      return NextResponse.json({ error: 'resend_failed' }, { status: 502 })
    }
  }
  return NextResponse.json({ sender: null })
}
