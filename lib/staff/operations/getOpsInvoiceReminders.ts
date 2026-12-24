import { createClient } from '@/lib/supabase/server'
import { getDemoToday } from '@/lib/helpers/demoDate'
import { isPayInFull } from '@/lib/booking/payInFull'
import { bookingWhatsApp } from '@/lib/customers/whatsapp'
import { termsFrom } from '@/lib/payments/terms'
import { balanceAutoState, balanceHandledByCamperFlow } from '@/lib/payments/balanceTask'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
function isUUID(v: unknown): v is string { return typeof v === 'string' && UUID_RE.test(v) }

type WaRow = { customer_phone?: string | null; staff_metadata?: unknown; booking_renters?: unknown }
function waFields(b: WaRow): { customerPhone: string | null; whatsapp: boolean | null } {
  const r = Array.isArray(b.booking_renters) ? b.booking_renters[0] : b.booking_renters
  const { phone, whatsapp } = bookingWhatsApp(b.customer_phone, b.staff_metadata as Record<string, unknown> | null,
    r as { phone?: string | null; phone_on_whatsapp?: boolean | null } | null)
  return { customerPhone: phone, whatsapp }
}

export interface OpsInvoiceReminder {
  type: 'balance_invoice' | 'pre_arrival' | 'return_prep' | 'review_request' | 'review_imported'
  key?: string
  id: string
  bookingId: string
  bookingNumber: string
  guestAccessToken: string
  customerName: string
  /** For the WhatsApp link (wa.me); null when the booking has none. The check-in phone when the
   *  guest confirmed it is on WhatsApp (153). */
  customerPhone: string | null
  /** 153: staff opt-in, else the guest's check-in answer, else null (unknown). */
  whatsapp?: boolean | null
  vehicleName: string
  pickupAt: string
  daysUntilPickup: number
  // return_prep / review_request only:
  returnAt?: string
  daysUntilReturn?: number
  returnIsToday?: boolean
  // balance_invoice only:
  dueAt?: string
  daysUntilDue?: number
}

export async function getOpsInvoiceReminders(): Promise<OpsInvoiceReminder[]> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.id || !isUUID(user.id)) return []
  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id

  if (!isUUID(companyId)) return []

  const { data: settings } = await supabase
    .from('company_settings')
    .select('payments_enabled, payment_own_invoice, payment_auto_balance, final_payment_reminders_enabled, pre_arrival_reminders_enabled, return_prep_reminders_enabled, review_request_reminders_enabled, final_payment_due_days, final_payment_urgent_days, company_timezone, pre_arrival_days_before_pickup, return_prep_days_before_return')
    .eq('id', companyId)
    .maybeSingle()

  const companyTimezone: string = (settings as any)?.company_timezone ?? 'UTC'
  const dateFmt = new Intl.DateTimeFormat('en-CA', { timeZone: companyTimezone, year: 'numeric', month: '2-digit', day: '2-digit' })

  const nowDate = await getDemoToday(companyId)
  const now = nowDate.getTime()
  const todayYMD = dateFmt.format(nowDate)
  const todayMs = Date.parse(todayYMD + 'T00:00:00Z')
  const daysFromToday = (iso: string | Date): number => {
    const d = typeof iso === 'string' ? new Date(iso) : iso
    return Math.round((Date.parse(dateFmt.format(d) + 'T00:00:00Z') - todayMs) / 86400000)
  }

  const [activeResult, completedResult] = await Promise.all([
    supabase
      .from('bookings')
      .select(`
        id,
        booking_number,
        guest_access_token,
        customer_name,
        customer_phone,
        staff_metadata,
        booking_renters ( phone, phone_on_whatsapp ),
        pickup_at,
        return_at,
        status,
        created_at,
        source_type,
        payment_type,
        free_stay,
        balance_invoice_sent,
        prearrival_whatsapp_sent,
        return_whatsapp_sent,
        balance_invoice_reminder_enabled,
        prearrival_reminder_enabled,
        return_prep_reminder_enabled,
        vehicles ( name )
      `)
      .eq('company_id', companyId)
      .in('status', ['confirmed', 'on_rent'])
      .gte('return_at', new Date(now).toISOString())
      .order('pickup_at', { ascending: true }),
    supabase
      .from('bookings')
      .select(`
        id,
        booking_number,
        guest_access_token,
        customer_name,
        customer_phone,
        staff_metadata,
        booking_renters ( phone, phone_on_whatsapp ),
        pickup_at,
        return_at,
        review_request_reminder_enabled,
        review_request_whatsapp_sent,
        vehicles ( name )
      `)
      .eq('company_id', companyId)
      .eq('status', 'completed')
      .not('review_request_whatsapp_sent', 'is', true)
      .gte('return_at', new Date(now - 14 * 86400 * 1000).toISOString())
      .order('return_at', { ascending: false }),
  ])

  if (activeResult.error) throw activeResult.error

  const results: OpsInvoiceReminder[] = []

  // Kevin 2026-12-14: when CamperFlow sends the balance request itself (Company → Payments), don't
  // remind staff about it; only when they still have to act (nothing requested, first payment open).
  const terms = termsFrom(settings as Record<string, unknown> | null)
  const paymentsByBooking = new Map<string, { kind: string; status: string; created_at: string | null }[]>()
  const activeIds = (activeResult.data ?? []).map((b) => b.id)
  if (terms.enabled && activeIds.length) {
    const { data: pays } = await supabase.from('booking_payments').select('booking_id, kind, status, created_at')
      .eq('company_id', companyId).in('booking_id', activeIds)
    for (const p of pays ?? []) {
      const list = paymentsByBooking.get(p.booking_id) ?? []
      list.push(p)
      paymentsByBooking.set(p.booking_id, list)
    }
  }

  for (const b of activeResult.data ?? []) {
    if (!b.pickup_at) continue
    const vehicle = b.vehicles
      ? Array.isArray(b.vehicles) ? b.vehicles[0] : b.vehicles
      : null
    const daysUntilPickup = daysFromToday(b.pickup_at)

    // Final payment check (settings audit fix 6): every booking with a balance to pay, so not only
    // split or custom: "Not set" (new, widget, imported bookings) counts too. Not for 100% upfront
    // or a special arrangement. Not yet sent.
    if (
      b.status === 'confirmed' &&
      daysUntilPickup <= ((settings as any)?.final_payment_due_days ?? 30) &&
      settings?.final_payment_reminders_enabled &&
      b.balance_invoice_reminder_enabled !== false &&
      b.payment_type !== 'full' &&
      b.free_stay !== true &&
      b.balance_invoice_sent !== true &&
      !balanceHandledByCamperFlow(balanceAutoState(terms, paymentsByBooking.get(b.id) ?? [])) &&
      // Booked inside the "late bookings pay in full" window: nothing left to invoice.
      !(b.created_at && isPayInFull(dateFmt.format(new Date(b.created_at)), dateFmt.format(new Date(b.pickup_at)), settings?.final_payment_urgent_days, b.source_type))
    ) {
      results.push({
        type: 'balance_invoice',
        id: b.id,
        bookingId: b.id,
        bookingNumber: b.booking_number ?? '',
        guestAccessToken: b.guest_access_token ?? '',
        customerName: b.customer_name ?? '',
        ...waFields(b),
        vehicleName: vehicle?.name ?? '',
        pickupAt: b.pickup_at,
        daysUntilPickup,
      })
    }

    // Pre-arrival WhatsApp: confirmed, not yet sent
    if (
      b.status === 'confirmed' &&
      daysUntilPickup <= ((settings as any)?.pre_arrival_days_before_pickup ?? 3) &&
      (settings?.pre_arrival_reminders_enabled ?? true) &&
      b.prearrival_reminder_enabled !== false &&
      b.prearrival_whatsapp_sent !== true
    ) {
      results.push({
        type: 'pre_arrival',
        id: `${b.id}-pre`,
        bookingId: b.id,
        bookingNumber: b.booking_number ?? '',
        guestAccessToken: b.guest_access_token ?? '',
        customerName: b.customer_name ?? '',
        ...waFields(b),
        vehicleName: vehicle?.name ?? '',
        pickupAt: b.pickup_at,
        daysUntilPickup,
      })
    }

    // Return-prep WhatsApp: confirmed/on_rent, not yet sent
    if (
      (settings?.return_prep_reminders_enabled ?? true) &&
      b.return_prep_reminder_enabled !== false &&
      b.return_at &&
      b.return_whatsapp_sent !== true
    ) {
      const daysUntilReturn = daysFromToday(b.return_at)
      if (daysUntilReturn <= ((settings as any)?.return_prep_days_before_return ?? 3)) results.push({
        type: 'return_prep',
        id: `${b.id}-return-prep`,
        bookingId: b.id,
        bookingNumber: b.booking_number ?? '',
        guestAccessToken: b.guest_access_token ?? '',
        customerName: b.customer_name ?? '',
        ...waFields(b),
        vehicleName: vehicle?.name ?? '',
        pickupAt: b.pickup_at,
        daysUntilPickup,
        returnAt: b.return_at,
        daysUntilReturn,
      })
    }
  }

  // Review-request WhatsApp: completed bookings, not yet sent
  if (settings?.review_request_reminders_enabled ?? true) {
    const todayStr = dateFmt.format(new Date(now))
    for (const b of completedResult.data ?? []) {
      if (!b.return_at) continue
      if (b.review_request_reminder_enabled === false) continue
      if (b.review_request_whatsapp_sent === true) continue
      const vehicle = b.vehicles
        ? Array.isArray(b.vehicles) ? b.vehicles[0] : b.vehicles
        : null
      const daysUntilPickup = daysFromToday(b.pickup_at ?? nowDate)
      const daysUntilReturn = daysFromToday(b.return_at)
      const returnIsToday = dateFmt.format(new Date(b.return_at)) === todayStr
      results.push({
        type: 'review_request',
        id: `${b.id}-review-request`,
        bookingId: b.id,
        bookingNumber: b.booking_number ?? '',
        guestAccessToken: b.guest_access_token ?? '',
        customerName: b.customer_name ?? '',
        ...waFields(b),
        vehicleName: vehicle?.name ?? '',
        pickupAt: b.pickup_at ?? '',
        daysUntilPickup,
        returnAt: b.return_at,
        daysUntilReturn,
        returnIsToday,
      })
    }
  }

  return results
}
