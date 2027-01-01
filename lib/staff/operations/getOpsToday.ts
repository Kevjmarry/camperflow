import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { staffBookings, staffOpsBookings } from '@/lib/supabase/staffBookings'
import { opsProfile, opsTimezoneRow } from '@/lib/staff/operations/opsLookups'
import { getDemoToday } from '@/lib/helpers/demoDate'

// Today list on Operations (usability audit, Kevin 2026-12-31): the jobs of the day that the other
// loaders don't already bring. Today's handovers come from getOpsPickupsToday on the page. This adds:
//   - returns due today or overdue, with their return checklist (one tap to start it);
//   - cleaning and mechanical jobs (Kevin 2027-01-01): the person's own jobs due today as rows, and for
//     managers one count line. Only vans back in the last 14 days that have not gone out again count,
//     so a season of never-ticked cleanings stays off the page;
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
  /** The return checklist is already started (staff step plans, 2027-01-01: "Continue return"). */
  started: boolean
}

/** One of the signed-in person's own jobs (cleaning or mechanical) due today or earlier. */
export interface OpsTodayJob {
  checklistId: string
  bookingId: string
  type: 'cleaning' | 'mechanical'
  vehicleName: string
  returnAt: string | null
  plannedAt: string
  /** Planned for today on the company's calendar (false: an earlier day, still open). */
  today: boolean
  started: boolean
}

/** Kevin 2027-01-01: jobs are one line for managers and rows only for the person doing them. */
export interface OpsTodayJobs {
  manager: boolean
  cleaning: number
  mechanical: number
  /** Open jobs with nobody on them. */
  unassigned: number
  /** One of those vans goes out within 48 hours. */
  urgent: boolean
  mine: OpsTodayJob[]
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

/** 245: a van problem given to me (or taken by me), planned today or earlier and not fixed. */
export interface OpsTodayProblem {
  id: string
  vehicleId: string
  vehicleName: string
  title: string | null
  blocking: boolean
  plannedAt: string
  today: boolean
}

/** Managers: things waiting for a manager's decision (Kevin 2027-01-01). */
export interface OpsTodayNeedYou {
  timeOff: number
  /** Van problems that stop the van going out, with nobody fixing them. */
  problems: number
}

/** A manager who also cleans or fixes vans (Kevin 2027-01-01): their own work in one line. */
export interface OpsTodayMine {
  /** Own jobs planned from today for the next 7 days. */
  jobs: number
  /** Own open van problems, any date. */
  problems: number
  /** Own time off still waiting for approval. */
  timeOffPending: number
}
export interface OpsToday {
  returns: OpsTodayReturn[]
  jobs: OpsTodayJobs
  reports: OpsTodayReport[]
  problems: OpsTodayProblem[]
  needYou: OpsTodayNeedYou
  mine: OpsTodayMine | null
}

const JOB_DAYS = 14
const DAY = 86_400_000
const NO_JOBS: OpsTodayJobs = { manager: false, cleaning: 0, mechanical: 0, unassigned: 0, urgent: false, mine: [] }
const NO_NEED: OpsTodayNeedYou = { timeOff: 0, problems: 0 }

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

export async function getOpsToday(): Promise<OpsToday> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  const profile = user ? await opsProfile(supabase, user.id) : null
  const companyId = profile?.company_id
  if (!companyId) return { returns: [], jobs: NO_JOBS, reports: [], problems: [], needYou: NO_NEED, mine: null }

  const nowMs = (await getDemoToday(companyId)).getTime()
  const nowIso = new Date(nowMs).toISOString()
  const jobsSince = new Date(nowMs - JOB_DAYS * DAY).toISOString()

  const [returnsRes, boardRes, reportsRes, tzRow] = await Promise.all([
    staffOpsBookings(supabase)
      .select('id, booking_number, customer_name, vehicle_name, return_at, ops_flag')
      .eq('company_id', companyId)
      .eq('operational_status', 'on_rent')
      .in('ops_flag', ['return_today', 'overdue_return'])
      .order('return_at', { ascending: true })
      .limit(30),
    // The job board (239): the jobs this person may see, with who is on each. Vans back in the last
    // 14 days (older, never-ticked jobs are no job for today) up to the ones due back tomorrow.
    supabase.rpc('list_job_board', { p_from: jobsSince, p_to: new Date(nowMs + DAY).toISOString() }),
    supabase.from('guest_reports')
      .select('id, kind, details, booking_id, created_at')
      .eq('company_id', companyId)
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(20),
    opsTimezoneRow(supabase, companyId),
  ])
  if (returnsRes.error) throw returnsRes.error
  if (reportsRes.error) throw reportsRes.error

  const returnRows = (returnsRes.data ?? []) as { id: string; booking_number: string; customer_name: string; vehicle_name: string; return_at: string; ops_flag: string }[]
  const ids = returnRows.map((r) => r.id)
  const { data: returnLists, error: rlError } = ids.length
    ? await supabase.from('checklist_instances').select('id, booking_id, status')
        .eq('company_id', companyId).eq('checklist_type', 'return').in('booking_id', ids)
    : { data: [], error: null }
  if (rlError) throw rlError
  const listOf = new Map<string, string>()
  const startedOf = new Set<string>()
  for (const ci of (returnLists ?? []) as { id: string; booking_id: string; status: string }[]) {
    if (!listOf.has(ci.booking_id) || ci.status !== 'completed') listOf.set(ci.booking_id, ci.id)
    if (ci.status === 'in_progress') startedOf.add(ci.booking_id)
  }

  const returns: OpsTodayReturn[] = returnRows.map((r) => ({
    bookingId: r.id,
    bookingNumber: r.booking_number,
    customerName: r.customer_name,
    vehicleName: r.vehicle_name,
    returnAt: r.return_at,
    overdue: r.ops_flag === 'overdue_return',
    checklistId: listOf.get(r.id) ?? null,
    started: startedOf.has(r.id),
  }))

  const jobs = await todayJobs(supabase, companyId, boardRes, nowMs, nowIso, jobsSince, tzRow.data?.company_timezone || 'UTC')

  type ReportRow = { id: string; kind: OpsTodayReport['kind']; details: { urgency?: string } | null; booking_id: string; created_at: string }
  // 248: the booking comes from staff_bookings (no guest name or phone for staff without handovers).
  const reportRows = (reportsRes.data ?? []) as ReportRow[]
  const reportBookingIds = [...new Set(reportRows.map((r) => r.booking_id).filter(Boolean))]
  const { data: reportBookings } = reportBookingIds.length
    ? await staffBookings(supabase).select('id, booking_number, customer_name, customer_phone, vehicles(name)').in('id', reportBookingIds)
    : { data: [] }
  const reportBooking = new Map<string, unknown>(((reportBookings ?? []) as { id: string }[]).map((b) => [b.id, b]))
  const reports: OpsTodayReport[] = reportRows
    .map((r) => {
      const b = one(reportBooking.get(r.booking_id) as { booking_number: string | null; customer_name: string | null; customer_phone: string | null; vehicles: { name: string } | { name: string }[] | null } | null)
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

  const tz = tzRow.data?.company_timezone || 'UTC'
  const manager = profile?.role === 'admin' || profile?.can_manage === true
  const trade = !!profile && (profile.can_clean === true || profile.can_mechanical === true || profile.is_trainee === true)
  const [problems, needYou, mine] = await Promise.all([
    myProblems(supabase, companyId, profile?.profile_id ?? null, nowMs, tz),
    manager ? needsManager(supabase, companyId) : Promise.resolve(NO_NEED),
    manager && trade && profile ? mineSummary(supabase, companyId, profile.profile_id, nowMs, tz) : Promise.resolve(null),
  ])

  return { returns, jobs, reports, problems, needYou, mine }
}

/** The "Mine" line for a manager with a trade: own jobs this coming week, own problems, own time off waiting. */
async function mineSummary(supabase: SupabaseClient, companyId: string, profileId: string, nowMs: number, tz: string): Promise<OpsTodayMine | null> {
  // From the start of today in the company's zone (a job planned this morning still counts).
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(nowMs))
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 14 * 3_600_000).toISOString() // covers every zone's midnight
  const to = new Date(nowMs + 7 * DAY).toISOString()
  const [claims, issues, timeOff] = await Promise.all([
    supabase.from('job_claims').select('planned_at').eq('company_id', companyId).eq('profile_id', profileId)
      .in('status', ['active', 'needs_reply']).gte('planned_at', from).lte('planned_at', to).limit(200),
    supabase.from('vehicle_issues').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('resolved', false).eq('assigned_profile_id', profileId),
    supabase.from('staff_unavailability').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('profile_id', profileId).eq('status', 'pending'),
  ])
  if (claims.error || issues.error || timeOff.error) {
    console.error('getOpsToday mine', claims.error?.message ?? issues.error?.message ?? timeOff.error?.message)
    return null
  }
  const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  const jobs = ((claims.data ?? []) as { planned_at: string }[]).filter((c) => dayOf(c.planned_at) >= today).length
  return { jobs, problems: issues.count ?? 0, timeOffPending: timeOff.count ?? 0 }
}

/** 245: my own van problems planned for today or before (a failed lookup shows none). */
async function myProblems(supabase: SupabaseClient, companyId: string, profileId: string | null, nowMs: number, tz: string): Promise<OpsTodayProblem[]> {
  if (!profileId) return []
  const dayOf = (iso: string | number) => new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  const todayDay = dayOf(nowMs)
  const { data, error } = await supabase.from('vehicle_issues')
    .select('id, vehicle_id, title, blocking, planned_at, vehicles(name)')
    .eq('company_id', companyId).eq('resolved', false).eq('assigned_profile_id', profileId)
    .order('planned_at', { ascending: true }).limit(20)
  if (error) { console.error('getOpsToday problems', error.message); return [] }
  type Row = { id: string; vehicle_id: string; title: string | null; blocking: boolean; planned_at: string | null; vehicles: unknown }
  return ((data ?? []) as Row[])
    .filter((r) => r.planned_at && dayOf(r.planned_at) <= todayDay)
    .map((r) => ({
      id: r.id, vehicleId: r.vehicle_id, title: r.title, blocking: r.blocking,
      vehicleName: one(r.vehicles as { name: string } | { name: string }[] | null)?.name ?? '',
      plannedAt: r.planned_at as string, today: dayOf(r.planned_at as string) === todayDay,
    }))
}

/** Managers: time off waiting for approval, and blocking van problems nobody is fixing. */
async function needsManager(supabase: SupabaseClient, companyId: string): Promise<OpsTodayNeedYou> {
  const [timeOff, problems] = await Promise.all([
    supabase.from('staff_unavailability').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', 'pending'),
    supabase.from('vehicle_issues').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('resolved', false).eq('blocking', true).is('assigned_profile_id', null),
  ])
  if (timeOff.error) console.error('getOpsToday time off', timeOff.error.message)
  if (problems.error) console.error('getOpsToday problems count', problems.error.message)
  return { timeOff: timeOff.count ?? 0, problems: problems.count ?? 0 }
}

type BoardJob = {
  instance_id: string; job_type: 'cleaning' | 'mechanical'; started: boolean; booking_id: string
  vehicle_name: string | null; booking_number: string | null; return_at: string | null; next_pickup_at: string | null
  claims: { planned_at: string; status: string; is_trainee: boolean; mine: boolean }[]
}

/** Jobs are extra on this page: a failed lookup leaves them out, never the whole page. */
async function todayJobs(
  supabase: SupabaseClient, companyId: string,
  boardRes: { data: unknown; error: { message: string } | null },
  nowMs: number, nowIso: string, jobsSince: string, timeZone: string,
): Promise<OpsTodayJobs> {
  const board = boardRes.data as { jobs?: BoardJob[]; me?: { can_manage?: boolean; profile_id?: string }; error?: string } | null
  if (boardRes.error || !board || board.error) {
    if (boardRes.error) console.error('getOpsToday job board', boardRes.error.message)
    return NO_JOBS
  }
  const all = board.jobs ?? []
  const manager = board.me?.can_manage === true

  // The bookings behind the jobs (same company): is the rental over, and on which van.
  const bookingIds = [...new Set(all.map((j) => j.booking_id))]
  const { data: bks, error: bkError } = await staffBookings(supabase)
    .select('id, vehicle_id, status').eq('company_id', companyId).in('id', bookingIds)
  if (bkError) { console.error('getOpsToday job bookings', bkError.message); return { ...NO_JOBS, manager } }
  const bookingOf = new Map(((bks ?? []) as { id: string; vehicle_id: string | null; status: string }[]).map((b) => [b.id, b]))

  // Once the same van has gone out on a later rental, the old job is no job for today.
  const vans = [...new Set([...bookingOf.values()].map((b) => b.vehicle_id).filter((v): v is string => !!v))]
  let later: { id: string; vehicle_id: string; pickup_at: string }[] = []
  if (vans.length) {
    const { data, error } = await staffBookings(supabase)
      .select('id, vehicle_id, pickup_at')
      .eq('company_id', companyId)
      .in('vehicle_id', vans)
      .in('status', ['on_rent', 'completed'])
      .lte('pickup_at', nowIso)
      .gt('pickup_at', jobsSince)
    if (error) console.error('getOpsToday later rentals', error.message)
    later = (data ?? []) as typeof later
  }
  const wentOut = (j: BoardJob) => {
    const van = bookingOf.get(j.booking_id)?.vehicle_id
    return !!van && !!j.return_at && later.some((b) => b.vehicle_id === van && b.id !== j.booking_id && Date.parse(b.pickup_at) >= Date.parse(j.return_at!))
  }

  const dayOf = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso))
  const todayDay = dayOf(nowIso)
  const out: OpsTodayJobs = { manager, cleaning: 0, mechanical: 0, unassigned: 0, urgent: false, mine: [] }
  for (const j of all) {
    const mine = j.claims.find((c) => c.mine && c.status === 'active')
    if (mine && dayOf(mine.planned_at) <= todayDay) {
      out.mine.push({
        checklistId: j.instance_id, bookingId: j.booking_id, type: j.job_type,
        vehicleName: j.vehicle_name || j.booking_number || '', returnAt: j.return_at,
        plannedAt: mine.planned_at, today: dayOf(mine.planned_at) === todayDay, started: j.started,
      })
    }
    // The count line: jobs whose rental is over (the van is back) and that has not gone out again.
    if (!manager || bookingOf.get(j.booking_id)?.status !== 'completed' || wentOut(j)) continue
    if (j.job_type === 'mechanical') out.mechanical += 1
    else out.cleaning += 1
    if (!j.claims.some((c) => c.status === 'active' && !c.is_trainee)) {
      out.unassigned += 1
      if (j.next_pickup_at && Date.parse(j.next_pickup_at) - nowMs < 2 * DAY) out.urgent = true
    }
  }
  await olderOwnJobs(supabase, companyId, board.me?.profile_id, new Set(all.map((j) => j.instance_id)), nowMs, dayOf, todayDay, out)
  out.mine.sort((a, b) => a.plannedAt.localeCompare(b.plannedAt))
  return out
}

/** A person's own job shows whatever the van's return date: a manager may put a cleaner on an older
 *  job (a van back since last season). The 14 days only limit what is counted for managers. */
async function olderOwnJobs(
  supabase: SupabaseClient, companyId: string, profileId: string | undefined, seen: Set<string>,
  nowMs: number, dayOf: (iso: string) => string, todayDay: string, out: OpsTodayJobs,
) {
  if (!profileId) return
  const { data: claims, error } = await supabase.from('job_claims')
    .select('checklist_instance_id, booking_id, job_type, planned_at')
    .eq('company_id', companyId).eq('profile_id', profileId).eq('status', 'active')
    .lte('planned_at', new Date(nowMs + DAY).toISOString())
    .order('planned_at').limit(20)
  if (error) { console.error('getOpsToday own jobs', error.message); return }
  const rows = ((claims ?? []) as { checklist_instance_id: string; booking_id: string; job_type: 'cleaning' | 'mechanical'; planned_at: string }[])
    .filter((c) => !seen.has(c.checklist_instance_id) && dayOf(c.planned_at) <= todayDay)
  if (!rows.length) return
  const [{ data: lists }, { data: bks }] = await Promise.all([
    supabase.from('checklist_instances').select('id, status').eq('company_id', companyId).in('id', rows.map((r) => r.checklist_instance_id)),
    staffBookings(supabase).select('id, booking_number, return_at, vehicles(name)').eq('company_id', companyId).in('id', rows.map((r) => r.booking_id)),
  ])
  const statusOf = new Map(((lists ?? []) as { id: string; status: string }[]).map((l) => [l.id, l.status]))
  const bookingOf = new Map(((bks ?? []) as unknown as { id: string; booking_number: string | null; return_at: string | null; vehicles: { name: string } | { name: string }[] | null }[]).map((b) => [b.id, b]))
  for (const r of rows) {
    const status = statusOf.get(r.checklist_instance_id)
    if (!status || status === 'completed') continue
    const b = bookingOf.get(r.booking_id)
    out.mine.push({
      checklistId: r.checklist_instance_id, bookingId: r.booking_id, type: r.job_type,
      vehicleName: one(b?.vehicles)?.name || b?.booking_number || '', returnAt: b?.return_at ?? null,
      plannedAt: r.planned_at, today: dayOf(r.planned_at) === todayDay, started: status !== 'pending',
    })
  }
}
