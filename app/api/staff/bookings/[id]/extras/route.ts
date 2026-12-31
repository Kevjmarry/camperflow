import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/contracts/signing'
import { applySelection, loadLines, selectionFromLines } from '@/lib/booking/bookingExtras'
import { loadPricingData } from '@/lib/booking/loadPricing'

// Extras phase 3 (migration 114): the booking's booked extras for the staff booking page.
// GET  → lines, change log, passengers, the extras / packages that can be added, permissions.
// POST { action: 'apply', adults, children, packageId, packageSkip, extras } → prices the new
//      selection and saves only what changed (untouched lines keep their saved price).
// POST { action: 'override', lineId, amount | null, reason } → price override (the database
//      checks the permission, requires a reason and stamps who and when).
// POST { action: 'swap', holdId, unitId } → another unit of the same extra (migration 116).
// 'apply' also reserves the equipment (migration 116); when some isn't free nothing is saved and the
// answer lists it; overrideReason (managers / price permission) overrides quota and counted stock.
// Runs under the staff member's session (RLS) and every query is scoped to their company.

export const runtime = 'nodejs'

const STATUS: Record<string, number> = {
  not_found: 404, no_vehicle: 409, invalid_dates: 409, no_prices: 409, too_many_guests: 400, invalid_input: 400,
  save_failed: 500, not_allowed: 403, reason_required: 400, equipment_unavailable: 409, invalid_unit: 400, unit_taken: 409,
}

async function ctx(id: string) {
  if (!isUuid(id)) return { error: NextResponse.json({ error: 'not_found' }, { status: 404 }) }
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: NextResponse.json({ error: 'unauthorized' }, { status: 401 }) }
  const { data: me } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
  if (!me?.company_id) return { error: NextResponse.json({ error: 'forbidden' }, { status: 403 }) }
  const companyId = me.company_id as string
  const { data: booking } = await supabase.from('bookings').select('id, vehicle_id, adults, children, package_skip')
    .eq('id', id).eq('company_id', companyId).maybeSingle()
  if (!booking) return { error: NextResponse.json({ error: 'not_found' }, { status: 404 }) }
  return { supabase, companyId, booking }
}

async function payload(c: Exclude<Awaited<ReturnType<typeof ctx>>, { error: NextResponse }>) {
  const { supabase, companyId, booking } = c
  const [lines, log, pricing, catalog, canOverride, vehicle, settings, holds, units, checks] = await Promise.all([
    loadLines(supabase, companyId, booking.id),
    supabase.from('booking_extras_log').select('id, action, kind, catalog_extra_id, name_i18n, old_values, new_values, reason, staff_id, created_at')
      .eq('booking_id', booking.id).eq('company_id', companyId).order('created_at', { ascending: false }).limit(50),
    loadPricingData(supabase, companyId),
    supabase.from('extras').select('id, name, name_i18n, description_i18n, needs_approval, active, requires, excludes').eq('company_id', companyId).order('sort_order'),
    supabase.rpc('current_staff_can_override_prices'),
    booking.vehicle_id ? supabase.from('vehicles').select('seats').eq('id', booking.vehicle_id).eq('company_id', companyId).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from('company_settings').select('booking_currency').eq('id', companyId).maybeSingle(),
    supabase.from('equipment_holds').select('id, extra_id, unit_id, quantity, source, override_reason')
      .eq('booking_id', booking.id).eq('company_id', companyId).order('extra_id').order('created_at'),
    supabase.from('extra_units').select('id, extra_id, label, status').eq('company_id', companyId).order('sort_order').order('label'),
    // Handover ticks and return results per item (extras phase 5, migration 117).
    supabase.from('booking_equipment_checks').select('stage, item_key, status').eq('booking_id', booking.id).eq('company_id', companyId),
  ])
  const staffIds = [...new Set((log.data ?? []).map((l) => l.staff_id).filter(Boolean))] as string[]
  const { data: staff } = staffIds.length
    ? await supabase.from('staff_profiles').select('profile_id, name').in('profile_id', staffIds).eq('company_id', companyId)
    : { data: [] }
  const unitRows = (units.data ?? []) as { id: string; extra_id: string; label: string; status: string }[]
  const nameOf = new Map((catalog.data ?? []).map((x) => [x.id as string, (x.name_i18n ?? null) as Record<string, string> | null ?? { en: x.name as string }]))
  // Same note the guest sees in the widget: the description and "on request" (e.g. pets).
  const noteOf = new Map((catalog.data ?? []).map((x) => [x.id as string, {
    description_i18n: (x.description_i18n ?? null) as Record<string, string> | null, needs_approval: x.needs_approval === true }]))
  const off = new Set((pricing?.overrides ?? []).filter((o) => o.disabled && o.vehicle_id === booking.vehicle_id).map((o) => o.charge_id))
  return {
    lines,
    selection: selectionFromLines(lines),
    adults: booking.adults, children: booking.children, packageSkip: booking.package_skip ?? [],
    seats: (vehicle.data as { seats: number | null } | null)?.seats ?? null,
    currency: settings.data?.booking_currency ?? pricing?.currency ?? 'EUR',
    canOverride: canOverride.data === true,
    options: {
      extras: (pricing?.charges ?? []).filter((ch) => ch.kind === 'extra' && ch.catalog_extra_id && !off.has(ch.id))
        .map((ch) => ({ catalog_extra_id: ch.catalog_extra_id!, name_i18n: nameOf.get(ch.catalog_extra_id!) ?? null, max_quantity: ch.max_quantity,
          description_i18n: noteOf.get(ch.catalog_extra_id!)?.description_i18n ?? null, needs_approval: noteOf.get(ch.catalog_extra_id!)?.needs_approval ?? false })),
      packages: (pricing?.charges ?? []).filter((ch) => ch.kind === 'package' && !off.has(ch.id))
        .map((ch) => ({
          id: ch.id, name_i18n: ch.name_i18n,
          items: (pricing?.package_items ?? []).filter((i) => i.package_id === ch.id)
            .map((i) => ({ catalog_extra_id: i.catalog_extra_id, name_i18n: nameOf.get(i.catalog_extra_id) ?? null, optional: !!i.optional, included_units: i.included_units ?? null })),
        })),
    },
    log: (log.data ?? []).map((l) => ({ ...l, staff_name: (staff ?? []).find((s) => s.profile_id === l.staff_id)?.name ?? null })),
    // Reserved equipment (migration 116) and, for tracked items, the units staff can swap to.
    equipment: ((holds.data ?? []) as { id: string; extra_id: string; unit_id: string | null; quantity: number; source: string; override_reason: string | null }[])
      .map((h) => ({ ...h, unit_label: unitRows.find((u) => u.id === h.unit_id)?.label ?? null, name_i18n: nameOf.get(h.extra_id) ?? null })),
    units: unitRows.filter((u) => u.status === 'available').map(({ id, extra_id, label }) => ({ id, extra_id, label })),
    checks: (checks.data ?? []) as { stage: string; item_key: string; status: string }[],
    // Needs / not-with rules (migration 119), for the editor's warning.
    rules: ((catalog.data ?? []) as { id: string; active: boolean; requires: string[] | null; excludes: string[] | null }[])
      .map((x) => ({ id: x.id, active: x.active, requires: x.requires ?? [], excludes: x.excludes ?? [], name_i18n: nameOf.get(x.id) ?? null })),
  }
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await ctx((await params).id)
  if ('error' in c) return c.error
  return NextResponse.json(await payload(c), { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await ctx((await params).id)
  if ('error' in c) return c.error
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  if (body.action === 'reprice') {
    // 237: after a date / van change or an un-cancel, the same selection is priced and reserved again
    // for the booking as it is now (lines made for other dates follow; equipment is held again).
    const { data: bk } = await c.supabase.from('bookings').select('adults, children, package_skip')
      .eq('id', c.booking.id).eq('company_id', c.companyId).maybeSingle()
    const current = selectionFromLines(await loadLines(c.supabase, c.companyId, c.booking.id))
    const res = await applySelection(c.supabase, c.companyId, c.booking.id, {
      adults: (bk?.adults as number | null) ?? null, children: (bk?.children as number | null) ?? null,
      packageId: current.packageId, extras: current.extras,
      packageSkip: Array.isArray(bk?.package_skip) ? (bk!.package_skip as unknown[]).filter((x): x is string => typeof x === 'string') : [],
      overrideReason: null,
    })
    if (!res.ok) {
      return NextResponse.json({ error: res.error, unavailable: 'unavailable' in res ? res.unavailable : undefined }, { status: STATUS[res.error] ?? 400 })
    }
  } else if (body.action === 'apply') {
    const toNum = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number(v))
    const extras = body.extras && typeof body.extras === 'object' && !Array.isArray(body.extras) ? body.extras as Record<string, number> : {}
    const packageId = typeof body.packageId === 'string' && isUuid(body.packageId) ? body.packageId : null
    const res = await applySelection(c.supabase, c.companyId, c.booking.id, {
      adults: toNum(body.adults), children: toNum(body.children), packageId, extras,
      packageSkip: Array.isArray(body.packageSkip) ? body.packageSkip.filter((x): x is string => typeof x === 'string') : [],
      overrideReason: typeof body.overrideReason === 'string' ? body.overrideReason.slice(0, 500) : null,
    })
    if (!res.ok) {
      return NextResponse.json({ error: res.error, unavailable: 'unavailable' in res ? res.unavailable : undefined }, { status: STATUS[res.error] ?? 400 })
    }
  } else if (body.action === 'override') {
    if (typeof body.lineId !== 'string' || !isUuid(body.lineId)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
    const amount = body.amount === null || body.amount === undefined || body.amount === '' ? null : Number(body.amount)
    if (amount !== null && (!Number.isFinite(amount) || amount < 0 || amount > 99999999)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    if (amount !== null && reason.length < 5) return NextResponse.json({ error: 'reason_required' }, { status: 400 })
    const { data, error } = await c.supabase.from('booking_extras')
      .update({ override_amount: amount === null ? null : Math.round(amount * 100) / 100, override_reason: amount === null ? null : reason })
      .eq('id', body.lineId).eq('booking_id', c.booking.id).eq('company_id', c.companyId).select('id')
    if (error) return NextResponse.json({ error: error.code === '42501' ? 'not_allowed' : error.code === '23514' ? 'reason_required' : 'save_failed' }, { status: error.code === '42501' ? 403 : error.code === '23514' ? 400 : 500 })
    if (!data?.length) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  } else if (body.action === 'swap') {
    if (typeof body.holdId !== 'string' || !isUuid(body.holdId) || typeof body.unitId !== 'string' || !isUuid(body.unitId)) {
      return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
    }
    // The hold must belong to this booking (the function checks the company and the unit).
    const { data: own } = await c.supabase.from('equipment_holds').select('id').eq('id', body.holdId)
      .eq('booking_id', c.booking.id).eq('company_id', c.companyId).maybeSingle()
    if (!own) return NextResponse.json({ error: 'not_found' }, { status: 404 })
    const { data, error } = await c.supabase.rpc('swap_equipment_unit', { p_hold_id: body.holdId, p_unit_id: body.unitId })
    if (error) return NextResponse.json({ error: 'save_failed' }, { status: 500 })
    const r = data as { ok: boolean; error?: string }
    if (!r.ok) return NextResponse.json({ error: r.error ?? 'save_failed' }, { status: STATUS[r.error ?? 'save_failed'] ?? 400 })
  } else {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  return NextResponse.json(await payload(c), { headers: { 'Cache-Control': 'no-store' } })
}
