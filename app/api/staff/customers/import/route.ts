import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import {
  cleanContact, fillsFor, matchExisting, type ExistingCustomer, type ImportContact,
} from '@/lib/customers/import/customerImport'

// Customer import (migration 171). Managers (admin or can_manage) only. The company is the
// caller's own (from the session, never from the body). Every row is cleaned and validated again
// here, and matched again against the company's clients as they are now: e-mail first, then a real
// phone, never a name; a match only fills empty fields. New clients are inserted in batches.
// Runs with the manager's session: RLS + company_id keep it to their company. No service-role key.

export const runtime = 'nodejs'
export const maxDuration = 60

const MAX_ROWS = 2000
const COLS = 'id, full_name, email, phone, company_name, notes, address, language, source_type, source_contact_id, source_created_at, marketing_opt_in'

type InRow = { key?: unknown; contact?: unknown }
type Result = { key: string; result: 'created' | 'updated' | 'unchanged' | 'error'; error?: string; id?: string }

function asContact(v: unknown): ImportContact | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const s = (k: string) => (typeof o[k] === 'string' ? (o[k] as string) : '')
  return {
    sourceType: o.sourceType === 'bookingmood_contacts' ? 'bookingmood_contacts' : 'csv',
    sourceContactId: s('sourceContactId') || null,
    fullName: s('fullName'), email: s('email'), phone: s('phone'), companyName: s('companyName'),
    notes: s('notes'), address: s('address'), language: s('language'),
    sourceCreatedAt: s('sourceCreatedAt') || null,
    marketingOptIn: o.marketingOptIn === true ? true : o.marketingOptIn === false ? false : null,
  }
}

const insertRow = (companyId: string, c: ImportContact, now: string) => ({
  company_id: companyId,
  full_name: c.fullName || null,
  email: c.email || null,
  phone: c.phone || null,
  company_name: c.companyName || null,
  notes: c.notes || null,
  address: c.address || null,
  language: c.language || null,
  source_type: c.sourceType,
  source_contact_id: c.sourceContactId,
  source_created_at: c.sourceCreatedAt,
  marketing_opt_in: c.marketingOptIn,
  imported_at: now,
})

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const [{ data: profile }, { data: canManage }] = await Promise.all([
    supabase.from('staff_profiles').select('company_id, active').eq('auth_user_id', user.id).maybeSingle(),
    supabase.rpc('current_staff_can_manage'),
  ])
  const companyId = profile?.company_id as string | undefined
  if (!companyId || profile?.active === false) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  if (canManage !== true) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  const body = (await request.json().catch(() => ({}))) as { rows?: unknown }
  const input = Array.isArray(body.rows) ? (body.rows as InRow[]) : []
  if (input.length === 0) return NextResponse.json({ error: 'no_rows' }, { status: 400 })
  if (input.length > MAX_ROWS) return NextResponse.json({ error: 'too_many' }, { status: 400 })

  // The company's clients as they are now (paged: the API returns at most 1000 rows per call).
  const existing: ExistingCustomer[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from('customers').select(COLS)
      .eq('company_id', companyId).order('id').range(from, from + 999)
    if (error) return NextResponse.json({ error: 'load_failed' }, { status: 500 })
    existing.push(...((data ?? []) as ExistingCustomer[]))
    if (!data || data.length < 1000) break
  }

  const now = new Date().toISOString()
  const results: Result[] = []
  const toCreate: { key: string; contact: ImportContact }[] = []

  for (let i = 0; i < input.length; i++) {
    const key = typeof input[i]?.key === 'string' ? String(input[i].key).slice(0, 40) : `r${i}`
    const raw = asContact(input[i]?.contact)
    if (!raw) { results.push({ key, result: 'error', error: 'invalid' }); continue }
    const { contact, emailInvalid } = cleanContact(raw)
    if (emailInvalid) { results.push({ key, result: 'error', error: 'email_invalid' }); continue }
    if (!contact.fullName && !contact.email && !contact.phone) { results.push({ key, result: 'error', error: 'empty' }); continue }

    const match = matchExisting(existing, contact)
      ?? matchExisting(toCreate.map((t, n) => ({ id: `new:${n}`, full_name: t.contact.fullName, email: t.contact.email, phone: t.contact.phone, source_type: t.contact.sourceType, source_contact_id: t.contact.sourceContactId })), contact)
    if (match?.id.startsWith('new:')) { results.push({ key, result: 'unchanged' }); continue }
    if (match) {
      const fills = fillsFor(match, contact)
      if (!Object.keys(fills).length) { results.push({ key, result: 'unchanged', id: match.id }); continue }
      const { error } = await supabase.from('customers').update({ ...fills, imported_at: now })
        .eq('id', match.id).eq('company_id', companyId)
      if (error) { results.push({ key, result: 'error', error: 'save_failed' }); continue }
      Object.assign(match, fills) // later rows see the filled values
      results.push({ key, result: 'updated', id: match.id })
      continue
    }
    toCreate.push({ key, contact })
  }

  // New clients in batches of 200; a failed batch is retried row by row for per-row results.
  for (let i = 0; i < toCreate.length; i += 200) {
    const batch = toCreate.slice(i, i + 200)
    const { data, error } = await supabase.from('customers')
      .insert(batch.map((b) => insertRow(companyId, b.contact, now))).select('id')
    if (!error && data && data.length === batch.length) {
      batch.forEach((b, n) => results.push({ key: b.key, result: 'created', id: (data[n] as { id: string }).id }))
      continue
    }
    for (const b of batch) {
      const one = await supabase.from('customers').insert(insertRow(companyId, b.contact, now)).select('id').single()
      if (one.error || !one.data) results.push({ key: b.key, result: 'error', error: one.error?.code === '23505' ? 'duplicate' : 'save_failed' })
      else results.push({ key: b.key, result: 'created', id: (one.data as { id: string }).id })
    }
  }

  const count = (r: Result['result']) => results.filter((x) => x.result === r).length
  return NextResponse.json({
    created: count('created'), updated: count('updated'), unchanged: count('unchanged'), errors: count('error'), results,
  })
}
