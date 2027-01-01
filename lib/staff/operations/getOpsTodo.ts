import { createClient } from '@/lib/supabase/server'
import { getDemoToday } from '@/lib/helpers/demoDate'
import { opsProfile } from './opsLookups'
import { termsFrom, addDays, daysBetween, depositRequestDay, autoBalanceDecision, type ExistingPayment } from '@/lib/payments/terms'

// Operations "To do" (Kevin 2026-12-29): one list of what is waiting on staff across all bookings,
// next to the Requests inbox: late payments, payments to request (when CamperFlow doesn't send them
// by itself), tax invoices to issue, check-ins to review, unsigned contracts close to pickup and
// deposits to refund. Same rules as the booking steps and the payments box; read-only.
// Every query is scoped by company_id on top of RLS. No service-role key, no DB change.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const isUUID = (v: unknown): v is string => typeof v === 'string' && UUID_RE.test(v)

export type OpsTodoKind =
  | 'late'          // a payment request is past its due date
  | 'contract'      // digital contract not signed, pickup within 2 days
  | 'requests'      // new booking requests waiting for a decision
  | 'balance_held'  // automatic balance waits: the first payment is still open
  | 'first'         // nothing requested yet on a confirmed booking
  | 'balance'       // balance window reached, not sent automatically
  | 'deposit'       // deposit-by-transfer day reached, not sent automatically
  | 'checkin'       // the guest sent the online check-in; staff haven't checked it
  | 'invoice'       // a paid payment needs its tax invoice
  | 'deposit_back'  // the return is finished, a paid deposit is still held (staff step plans, 2027-01-01)
  | 'refund'        // a deposit is marked to refund
  // Staff step plans (2027-01-01): what others raised and a manager has to pick up, as count lines.
  | 'guest_reports' // open guest reports
  | 'time_off'      // time off waiting for approval
  | 'problems'      // open van problems with nobody on them

export interface OpsTodoItem {
  key: string
  kind: OpsTodoKind
  /** Booking page section the line opens (hash id), or null for the Requests inbox. */
  section: 'booking-money' | 'booking-renter' | 'booking-contract' | null
  bookingId: string | null
  bookingNumber: string | null
  customerName: string | null
  /** Days from today to pickup (company time zone); null when not about one booking. */
  pickupIn: number | null
  /** late: days past the due date. */
  daysLate?: number
  /** Payment number (PF-…) for payment lines. */
  paymentNumber?: string
  /** requests and the count lines: how many. */
  count?: number
  /** Count lines: the staff page the line opens (under /staff). */
  path?: string
}

const ORDER: OpsTodoKind[] = ['late', 'contract', 'requests', 'balance_held', 'first', 'balance', 'deposit', 'checkin', 'invoice', 'deposit_back', 'refund', 'guest_reports', 'problems', 'time_off']
const SECTION: Record<OpsTodoKind, OpsTodoItem['section']> = {
  late: 'booking-money', contract: 'booking-contract', requests: null, balance_held: 'booking-money', first: 'booking-money',
  balance: 'booking-money', deposit: 'booking-money', checkin: 'booking-renter', invoice: 'booking-money', deposit_back: 'booking-money', refund: 'booking-money',
  guest_reports: null, time_off: null, problems: null,
}

type BookingRow = {
  id: string; booking_number: string | null; customer_name: string | null; status: string; pickup_at: string | null
  free_stay?: boolean | null; free_stay_deposit?: boolean | null
}
type PayRow = {
  id: string; booking_id: string; number: string; kind: string; status: string; amount: number; due_date: string | null
  invoice_status: string; refund_status: string | null; bookings: BookingRow | BookingRow[] | null
}

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

export async function getOpsTodo(): Promise<OpsTodoItem[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.id || !isUUID(user.id)) return []
  const profile = await opsProfile(supabase, user.id)
  const companyId = profile?.company_id
  if (!isUUID(companyId)) return []

  const { data: settings } = await supabase
    .from('company_settings')
    .select('company_timezone, payments_enabled, payment_first_kind, payment_first_value, payment_first_due_days, final_payment_due_days, final_payment_urgent_days, payment_default_method, payment_own_invoice, deposit_method, deposit_amount, deposit_due_days, payment_auto_balance')
    .eq('id', companyId)
    .maybeSingle()
  const tz: string = (settings as { company_timezone?: string } | null)?.company_timezone ?? 'UTC'
  const terms = termsFrom(settings as Record<string, unknown> | null)
  const dayFmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
  const nowDate = await getDemoToday(companyId)
  const today = dayFmt.format(nowDate)
  const dayOf = (iso: string) => dayFmt.format(new Date(iso))

  // Upcoming confirmed bookings: far enough ahead for the balance and deposit windows.
  const lookAhead = Math.max(terms.balanceDueDays, terms.depositDueDays + terms.firstDueDays, 2) + 1
  const fromIso = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString()
  const toIso = new Date(Date.parse(`${addDays(today, lookAhead)}T00:00:00Z`) + 86_400_000).toISOString()

  // Deposits to give back: returns finished in the last 30 days (older ones would sit here for good).
  const heldSince = new Date(Date.parse(`${today}T00:00:00Z`) - 30 * 86_400_000).toISOString()
  const [requestsRes, openPaysRes, upcomingRes, rentersRes, contractsAddonRes, heldRes, reportsRes, timeOffRes, problemsRes] = await Promise.all([
    supabase.from('booking_requests').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('status', 'pending').gt('expires_at', nowDate.toISOString()),
    // Payments that need staff: open (maybe late), tax invoice to issue, deposit to refund.
    supabase.from('booking_payments')
      .select('id, booking_id, number, kind, status, amount, due_date, invoice_status, refund_status, bookings(id, booking_number, customer_name, status, pickup_at)')
      .eq('company_id', companyId)
      .or('status.in.(requested,partly_paid),invoice_status.eq.to_send,refund_status.eq.to_refund')
      .limit(500),
    supabase.from('bookings')
      .select('id, booking_number, customer_name, status, pickup_at, free_stay, free_stay_deposit')
      .eq('company_id', companyId).eq('status', 'confirmed')
      .gte('pickup_at', fromIso).lt('pickup_at', toIso)
      .order('pickup_at').limit(300),
    supabase.from('booking_renters')
      .select('booking_id, submitted_at, verified_at, bookings(id, booking_number, customer_name, status, pickup_at)')
      .eq('company_id', companyId).not('submitted_at', 'is', null).is('verified_at', null)
      .limit(200),
    supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'digital_contracts' }),
    supabase.from('booking_payments')
      .select('id, booking_id, number, bookings!inner(id, booking_number, customer_name, status, return_at)')
      .eq('company_id', companyId).eq('kind', 'deposit').eq('status', 'paid').is('refund_status', null)
      .eq('bookings.status', 'completed').gte('bookings.return_at', heldSince)
      .limit(200),
    supabase.from('guest_reports').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', 'open'),
    supabase.from('staff_unavailability').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('status', 'pending'),
    supabase.from('vehicle_issues').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('resolved', false).is('assigned_profile_id', null),
  ])

  const items: OpsTodoItem[] = []
  const add = (kind: OpsTodoKind, b: BookingRow | null, extra: Partial<OpsTodoItem> = {}, keyPart = '') => {
    items.push({
      key: `${kind}:${b?.id ?? ''}${keyPart}`, kind, section: SECTION[kind],
      bookingId: b?.id ?? null, bookingNumber: b?.booking_number ?? null, customerName: b?.customer_name ?? null,
      pickupIn: b?.pickup_at ? daysBetween(today, dayOf(b.pickup_at)) : null, ...extra,
    })
  }

  const requestCount = requestsRes.count ?? 0
  if (requestCount > 0) add('requests', null, { count: requestCount })
  if ((reportsRes.count ?? 0) > 0) add('guest_reports', null, { count: reportsRes.count ?? 0, path: 'requests' })
  if ((timeOffRes.count ?? 0) > 0) add('time_off', null, { count: timeOffRes.count ?? 0, path: 'team' })
  if ((problemsRes.count ?? 0) > 0) add('problems', null, { count: problemsRes.count ?? 0, path: 'problems' })

  for (const p of (openPaysRes.data ?? []) as PayRow[]) {
    const b = one(p.bookings)
    if (!b || b.status === 'blocked') continue
    if ((p.status === 'requested' || p.status === 'partly_paid') && b.status !== 'cancelled' && p.due_date && p.due_date < today) {
      add('late', b, { daysLate: daysBetween(p.due_date, today), paymentNumber: p.number }, `:${p.id}`)
    }
    if (p.invoice_status === 'to_send' && p.status !== 'cancelled') add('invoice', b, { paymentNumber: p.number }, `:${p.id}`)
    if (p.refund_status === 'to_refund') add('refund', b, { paymentNumber: p.number }, `:${p.id}`)
  }

  // "Give back now" on the return checklist: the deposit went back by hand, nothing is held.
  const held = (heldRes.data ?? []) as unknown as { id: string; booking_id: string; number: string; bookings: BookingRow | BookingRow[] | null }[]
  const heldIds = [...new Set(held.map((p) => p.booking_id))]
  const { data: gaveBack } = heldIds.length
    ? await supabase.from('checklist_instances').select('booking_id')
        .eq('company_id', companyId).eq('checklist_type', 'return').eq('return_deposit_status', 'returned').in('booking_id', heldIds)
    : { data: [] as { booking_id: string }[] }
  const gaveBackIds = new Set(((gaveBack ?? []) as { booking_id: string }[]).map((r) => r.booking_id))
  for (const p of held) {
    if (gaveBackIds.has(p.booking_id)) continue
    const b = one(p.bookings)
    // No pickup countdown on these lines: the stay is over.
    if (b) add('deposit_back', { ...b, pickup_at: null }, { paymentNumber: p.number }, `:${p.id}`)
  }

  // Payments to request: what CamperFlow doesn't do by itself (same rules as the nightly job).
  const upcoming = (upcomingRes.data ?? []) as BookingRow[]
  const upcomingIds = upcoming.map((b) => b.id)
  const [paysRes, signedRes] = upcomingIds.length ? await Promise.all([
    supabase.from('booking_payments').select('booking_id, kind, status, amount')
      .eq('company_id', companyId).in('booking_id', upcomingIds),
    contractsAddonRes.data === true
      ? supabase.from('contracts').select('booking_id').eq('company_id', companyId).eq('status', 'signed').in('booking_id', upcomingIds)
      : Promise.resolve({ data: [] as { booking_id: string }[] }),
  ]) : [{ data: [] }, { data: [] }]
  const paysBy = new Map<string, ExistingPayment[]>()
  for (const r of (paysRes.data ?? []) as { booking_id: string; kind: string; status: string; amount: number }[]) {
    const list = paysBy.get(r.booking_id) ?? []
    list.push({ kind: r.kind as ExistingPayment['kind'], status: r.status, amount: Number(r.amount) })
    paysBy.set(r.booking_id, list)
  }
  const signed = new Set(((signedRes.data ?? []) as { booking_id: string }[]).map((r) => r.booking_id))

  for (const b of upcoming) {
    if (!b.pickup_at) continue
    const pickup = dayOf(b.pickup_at)
    const lead = daysBetween(today, pickup)
    if (lead < 0) continue
    if (contractsAddonRes.data === true && lead <= 2 && !signed.has(b.id)) add('contract', b)

    if (!terms.enabled || terms.ownInvoice) continue // own invoices: the Reminders tile covers the balance
    const live = (paysBy.get(b.id) ?? []).filter((p) => p.status !== 'cancelled')
    const money = live.filter((p) => p.kind !== 'deposit' && p.kind !== 'voucher')
    const freeStay = b.free_stay === true
    if (!freeStay) {
      if (!money.length) {
        add('first', b)
      } else if (!money.some((p) => p.kind === 'balance' || p.kind === 'full') && lead <= terms.balanceDueDays) {
        if (terms.autoBalance) {
          if (autoBalanceDecision({ terms, today, pickup, existing: live }) === 'manager') add('balance_held', b)
        } else {
          add('balance', b)
        }
      }
    }
    // Deposit by transfer: automatic once something was requested and automatic sending is on.
    const depositWanted = terms.depositMethod === 'transfer' && (terms.depositAmount ?? 0) > 0 && (!freeStay || b.free_stay_deposit === true)
    if (depositWanted && !live.some((p) => p.kind === 'deposit') && today >= depositRequestDay(terms, pickup)) {
      const automatic = terms.autoBalance && money.length > 0
      if (!automatic && money.length > 0) add('deposit', b)
    }
  }

  for (const r of (rentersRes.data ?? []) as { booking_id: string; bookings: BookingRow | BookingRow[] | null }[]) {
    const b = one(r.bookings)
    if (!b || !['confirmed', 'on_rent'].includes(b.status)) continue
    add('checkin', b)
  }

  const rank = (k: OpsTodoKind) => ORDER.indexOf(k)
  return items.sort((a, b) =>
    rank(a.kind) - rank(b.kind)
    || (b.daysLate ?? 0) - (a.daysLate ?? 0)
    || (a.pickupIn ?? 9999) - (b.pickupIn ?? 9999))
}
