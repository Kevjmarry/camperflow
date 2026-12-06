import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/contracts/signing'
import { applySelection, loadLines, selectionFromLines } from '@/lib/booking/bookingExtras'

// Guest portal PR 3 (migration 121): a manager decides a guest's add-on request.
// POST { requestId, action: 'approve' } → adds the requested extras / package to the booking
//      through the normal extras editor (applySelection: today's prices, equipment reservation,
//      change log), then marks the request approved. Quantities are "at least", so approving
//      twice never adds things twice.
// POST { requestId, action: 'decline', reason } → declined; the guest sees the reason.
// Runs under the manager's session (RLS); every query is scoped to their company.

export const runtime = 'nodejs'

const STATUS: Record<string, number> = {
  not_found: 404, not_allowed: 403, invalid_input: 400, reason_required: 400, no_vehicle: 409, invalid_dates: 409,
  no_prices: 409, too_many_guests: 400, save_failed: 500, equipment_unavailable: 409,
}
const fail = (error: string, extra?: Record<string, unknown>) => NextResponse.json({ error, ...extra }, { status: STATUS[error] ?? 400 })

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const bookingId = (await params).id
  if (!isUuid(bookingId)) return fail('not_found')
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: me } = await supabase.from('staff_profiles').select('company_id, role, can_manage').eq('auth_user_id', user.id).maybeSingle()
  if (!me?.company_id) return fail('not_allowed')
  if (!(me.role === 'admin' || me.can_manage === true)) return fail('not_allowed')
  const companyId = me.company_id as string

  const body = (await req.json().catch(() => null)) as { requestId?: unknown; action?: unknown; reason?: unknown } | null
  if (!body || typeof body.requestId !== 'string' || !isUuid(body.requestId) || (body.action !== 'approve' && body.action !== 'decline')) {
    return fail('invalid_input')
  }

  const { data: request } = await supabase.from('booking_addon_requests').select('id, status, extras, package_id')
    .eq('id', body.requestId).eq('booking_id', bookingId).eq('company_id', companyId).maybeSingle()
  if (!request || request.status !== 'pending') return fail('not_found')

  if (body.action === 'decline') {
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    const { data, error } = await supabase.rpc('decide_addon_request', { p_request_id: request.id, p_status: 'declined', p_reason: reason })
    const r = data as { ok?: boolean; error?: string } | null
    if (error || !r?.ok) return fail(r?.error ?? 'save_failed')
    return NextResponse.json({ ok: true })
  }

  const { data: booking } = await supabase.from('bookings').select('id, adults, children, package_skip')
    .eq('id', bookingId).eq('company_id', companyId).maybeSingle()
  if (!booking) return fail('not_found')
  const current = selectionFromLines(await loadLines(supabase, companyId, bookingId))
  const extras: Record<string, number> = { ...current.extras }
  for (const [id, n] of Object.entries((request.extras ?? {}) as Record<string, number>)) {
    extras[id] = Math.max(extras[id] ?? 0, Math.floor(Number(n)) || 0)
  }
  const packageId = current.packageId ?? (request.package_id as string | null)
  const res = await applySelection(supabase, companyId, bookingId, {
    extras, packageId, adults: booking.adults, children: booking.children,
    packageSkip: current.packageId ? ((booking.package_skip ?? []) as string[]) : [],
  })
  if (!res.ok) return fail(res.error, 'unavailable' in res ? { unavailable: res.unavailable } : undefined)

  const { data, error } = await supabase.rpc('decide_addon_request', { p_request_id: request.id, p_status: 'approved', p_reason: null })
  const r = data as { ok?: boolean; error?: string } | null
  if (error || !r?.ok) return fail(r?.error ?? 'save_failed')
  return NextResponse.json({ ok: true })
}
