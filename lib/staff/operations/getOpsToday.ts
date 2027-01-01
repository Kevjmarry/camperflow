import { createClient } from '@/lib/supabase/server'
import { opsProfile } from '@/lib/staff/operations/opsLookups'
import { getDemoToday } from '@/lib/helpers/demoDate'

// Today list on Operations (usability audit, Kevin 2026-12-31): the jobs of the day that the other
// loaders don't already bring. Today's handovers come from getOpsPickupsToday on the page. This adds:
//   - returns due today or overdue, with their return checklist (one tap to start it);
//   - vans to clean: cleaning checklists not finished whose rental has ended, back in the last 14 days
//     and still the van's latest rental (Kevin 2027-01-01: old season cleanings never ticked off stay off);
//   - guest problem reports still open (a guest who "needs help" first).
// Every read is scoped to the staff member's company, on top of RLS.

export interface OpsTodayReturn {
  bookingId: string
  bookingNumber: string
  customerName: string
  vehicleName: string
  returnAt: string
  overdue: boolean
  checklistId: string | null
}

export interface OpsTodayCleaning {
  checklistId: string
  bookingId: string
  bookingNumber: string | null
  vehicleName: string
  returnAt: string | null
  started: boolean
  /** 239: who claimed the cleaning and when (trainees counted apart). */
  people: { name: string; plannedAt: string }[]
  trainees: number
}

export interface OpsTodayReport {
  id: string
  kind: 'problem' | 'self_return' | 'lost_item'
  needsHelp: boolean
  bookingId: string
  bookingNumber: string | null
  customerName: string | null
  customerPhone: string | null
  vehicleName: string | null
  createdAt: string
}

export interface OpsToday {
  returns: OpsTodayReturn[]
  cleaning: OpsTodayCleaning[]
  reports: OpsTodayReport[]
}

const CLEAN_DAYS = 14

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

export async function getOpsToday(): Promise<OpsToday> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const profile = user ? await opsProfile(supabase, user.id) : null
  const companyId = profile?.company_id
  if (!companyId) return { returns: [], cleaning: [], reports: [] }

  const nowMs = (await getDemoToday(companyId)).getTime()
  const nowIso = new Date(nowMs).toISOString()
  const cleanSince = new Date(nowMs - CLEAN_DAYS * 86_400_000).toISOString()

  const [returnsRes, cleaningRes, reportsRes] = await Promise.all([
    supabase.from('ops_bookings')
      .select('id, booking_number, customer_name, vehicle_name, return_at, ops_flag')
      .eq('company_id', companyId)
      .eq('operational_status', 'on_rent')
      .in('ops_flag', ['return_today', 'overdue_return'])
      .order('return_at', { ascending: true })
      .limit(30),
    supabase.from('checklist_instances')
      .select('id, status, booking_id, bookings!inner(id, booking_number, status, return_at, vehicle_id, company_id, vehicles(name))')
      .eq('company_id', companyId)
      .eq('checklist_type', 'cleaning')
      .neq('status', 'completed')
      .eq('bookings.company_id', companyId)
      .eq('bookings.status', 'completed')
      .gte('bookings.return_at', cleanSince)
      .limit(30),
    supabase.from('guest_reports')
      .select('id, kind, details, booking_id, created_at, bookings(booking_number, customer_name, customer_phone, vehicles(name))')
      .eq('company_id', companyId)
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(20),
  ])
  if (returnsRes.error) throw returnsRes.error
  if (cleaningRes.error) throw cleaningRes.error
  if (reportsRes.error) throw reportsRes.error

  const returnRows = (returnsRes.data ?? []) as { id: string; booking_number: string; customer_name: string; vehicle_name: string; return_at: string; ops_flag: string }[]
  const ids = returnRows.map((r) => r.id)
  const { data: returnLists, error: rlError } = ids.length
    ? await supabase.from('checklist_instances').select('id, booking_id, status')
        .eq('company_id', companyId).eq('checklist_type', 'return').in('booking_id', ids)
    : { data: [], error: null }
  if (rlError) throw rlError
  const listOf = new Map<string, string>()
  for (const ci of (returnLists ?? []) as { id: string; booking_id: string; status: string }[]) {
    if (!listOf.has(ci.booking_id) || ci.status !== 'completed') listOf.set(ci.booking_id, ci.id)
  }

  const returns: OpsTodayReturn[] = returnRows.map((r) => ({
    bookingId: r.id,
    bookingNumber: r.booking_number,
    customerName: r.customer_name,
    vehicleName: r.vehicle_name,
    returnAt: r.return_at,
    overdue: r.ops_flag === 'overdue_return',
    checklistId: listOf.get(r.id) ?? null,
  }))

  type CleanRow = { id: string; status: string; booking_id: string; bookings: unknown }
  const vanOf = new Map<string, string | null>()
  let cleaning: OpsTodayCleaning[] = ((cleaningRes.data ?? []) as CleanRow[])
    .map((c) => {
      const b = one(c.bookings as { booking_number: string | null; return_at: string | null; vehicle_id: string | null; vehicles: { name: string } | { name: string }[] | null } | null)
      vanOf.set(c.id, b?.vehicle_id ?? null)
      return {
        checklistId: c.id,
        bookingId: c.booking_id,
        bookingNumber: b?.booking_number ?? null,
        vehicleName: one(b?.vehicles)?.name ?? '',
        returnAt: b?.return_at ?? null,
        started: c.status === 'in_progress',
        people: [] as { name: string; plannedAt: string }[],
        trainees: 0,
      }
    })
    .sort((a, b) => (a.returnAt ?? '').localeCompare(b.returnAt ?? ''))

  // Kevin 2027-01-01: once the same van has gone out on a later rental, its old cleaning is no job for today.
  const vans = [...new Set([...vanOf.values()].filter((v): v is string => !!v))]
  if (cleaning.length && vans.length) {
    const earliest = cleaning.reduce((m, c) => (c.returnAt && (!m || c.returnAt < m) ? c.returnAt : m), '' as string)
    const { data: later, error: laterError } = await supabase.from('bookings')
      .select('id, vehicle_id, pickup_at')
      .eq('company_id', companyId)
      .in('vehicle_id', vans)
      .in('status', ['confirmed', 'on_rent', 'completed'])
      .lte('pickup_at', nowIso)
      .gt('pickup_at', earliest || cleanSince)
    // A failed lookup keeps the cleanings listed, never hides the page.
    if (laterError) console.error('getOpsToday later rentals', laterError.message)
    const out = (later ?? []) as { id: string; vehicle_id: string; pickup_at: string }[]
    cleaning = cleaning.filter((c) => {
      const van = vanOf.get(c.checklistId)
      return !van || !c.returnAt || !out.some((b) => b.vehicle_id === van && b.id !== c.bookingId && b.pickup_at > c.returnAt!)
    })
  }

  // 239: who is on each cleaning (job claims of the same company).
  if (cleaning.length) {
    const { data: claims, error: claimsError } = await supabase.from('job_claims')
      .select('checklist_instance_id, planned_at, is_trainee, staff:staff_profiles!job_claims_profile_id_fkey(name, email)')
      .eq('company_id', companyId).eq('status', 'active')
      .in('checklist_instance_id', cleaning.map((c) => c.checklistId))
      .order('planned_at')
    // Who is on a cleaning is extra: a failed lookup leaves the names out, never the whole page.
    if (claimsError) console.error('getOpsToday job_claims', claimsError.message)
    const byId = new Map(cleaning.map((c) => [c.checklistId, c]))
    for (const cl of (claims ?? []) as unknown as { checklist_instance_id: string; planned_at: string; is_trainee: boolean; staff: { name: string | null; email: string | null } | null }[]) {
      const c = byId.get(cl.checklist_instance_id)
      if (!c) continue
      if (cl.is_trainee) c.trainees += 1
      else c.people.push({ name: cl.staff?.name || cl.staff?.email || '?', plannedAt: cl.planned_at })
    }
  }

  type ReportRow = { id: string; kind: OpsTodayReport['kind']; details: { urgency?: string } | null; booking_id: string; created_at: string; bookings: unknown }
  const reports: OpsTodayReport[] = ((reportsRes.data ?? []) as ReportRow[])
    .map((r) => {
      const b = one(r.bookings as { booking_number: string | null; customer_name: string | null; customer_phone: string | null; vehicles: { name: string } | { name: string }[] | null } | null)
      return {
        id: r.id,
        kind: r.kind,
        needsHelp: r.kind === 'problem' && r.details?.urgency === 'need_help',
        bookingId: r.booking_id,
        bookingNumber: b?.booking_number ?? null,
        customerName: b?.customer_name ?? null,
        customerPhone: b?.customer_phone ?? null,
        vehicleName: one(b?.vehicles)?.name ?? null,
        createdAt: r.created_at,
      }
    })
    .sort((a, b) => Number(b.needsHelp) - Number(a.needsHelp))

  return { returns, cleaning, reports }
}
