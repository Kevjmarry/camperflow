import webpush from 'web-push'
import { getTranslations } from 'next-intl/server'
import { isPushServiceEndpoint } from './types'

// Push notifications PR 1: sends one push to one device with web-push (VAPID).
// Server-only. Keys come from Vercel env: NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.

const LOCALES = ['en', 'de', 'sk', 'pl', 'cs']

// web-push 3.6 calls Node's url.parse() on every send, which prints a DEP0169 deprecation warning
// that Vercel logs as an error. Drop only that warning; every other warning is printed as before.
const g = globalThis as { __cfMuteDep0169?: boolean }
if (!g.__cfMuteDep0169) {
  g.__cfMuteDep0169 = true
  const emit = process.emitWarning.bind(process) as (...args: unknown[]) => void
  process.emitWarning = ((...args: unknown[]) => {
    const [, opt, code] = args
    const c = typeof opt === 'object' && opt !== null ? (opt as { code?: string }).code : code
    if (c === 'DEP0169') return
    emit(...args)
  }) as typeof process.emitWarning
}

let configured = false
export function pushConfigured(): boolean {
  if (configured) return true
  const pub = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY?.trim()
  const priv = process.env.VAPID_PRIVATE_KEY?.trim()
  if (!pub || !priv) return false
  const subject = process.env.NEXT_PUBLIC_APP_URL?.trim() || 'https://app.camperflow.io'
  webpush.setVapidDetails(subject, pub, priv)
  configured = true
  return true
}

export interface PushDevice { endpoint: string; p256dh: string; auth: string; locale: string }
export interface PushMessage { title: string; body: string; url: string; tag?: string }

export type SendResult = 'sent' | 'gone' | 'failed'

/** 'gone' = the browser dropped this subscription (404/410): delete the device. */
export async function sendToDevice(device: PushDevice, msg: PushMessage): Promise<{ result: SendResult; error?: string }> {
  if (!isPushServiceEndpoint(device.endpoint)) return { result: 'gone', error: 'not a push service' }
  try {
    await webpush.sendNotification(
      { endpoint: device.endpoint, keys: { p256dh: device.p256dh, auth: device.auth } },
      JSON.stringify(msg),
      { TTL: 12 * 3600, urgency: 'normal', timeout: 10_000 },
    )
    return { result: 'sent' }
  } catch (e) {
    const status = (e as { statusCode?: number }).statusCode
    if (status === 404 || status === 410) return { result: 'gone', error: String(status) }
    return { result: 'failed', error: `${status ?? ''} ${(e as Error).message ?? e}`.trim().slice(0, 300) }
  }
}

function safeLocale(l: string): string {
  return LOCALES.includes(l) ? l : 'en'
}

// Notification type → key in the 'push' messages namespace.
const MESSAGE_KEYS: Record<string, string> = {
  missed_handover: 'missedHandover',
  new_booking_request: 'newBookingRequest',
  request_expiring: 'requestExpiring',
  handover_tomorrow: 'handoverTomorrow',
  return_today: 'returnToday',
  overdue_return: 'overdueReturn',
  booking_cancelled: 'bookingCancelled',
  compliance_due_soon: 'complianceDueSoon',
  compliance_expired: 'complianceExpired',
  vehicle_issue_reported: 'vehicleIssueReported',
  guest_report: 'guestReport',
  guest_message: 'guestMessage',
  contract_unsigned: 'contractUnsigned',
  balance_due: 'balanceDue',
  checkin_done: 'checkinDone',
  plan_trial: 'planTrial7d',
  payment_received: 'paymentReceived',
  payment_overdue: 'paymentOverdue',
  staff_time_off: 'staffTimeOff',
  voucher_ordered: 'voucherOrdered',
  voucher_expiring: 'voucherExpiring',
  job_open: 'jobOpen',
  job_time_beaten: 'jobTimeBeaten',
  job_replaced: 'jobReplaced',
  job_back: 'jobBack',
  job_unclaimed: 'jobUnclaimed',
  job_dropped: 'jobDropped',
  job_assigned: 'jobAssigned',
  job_to_assign: 'jobToAssign',
  time_off_decided: 'timeOffApproved',
  time_off_cancelled: 'timeOffCancelled',
  pay_recorded: 'payRecorded',
  manager_needed: 'managerNeededDriver',
}

// System document types → key in 'vehicleDetail.compliance.systemTypes' (same as the vehicle screens).
const SYSTEM_DOC_KEYS: Record<string, string> = {
  'technical-inspection': 'technicalInspection',
  insurance: 'insurance',
  'gas-inspection': 'gasInspection',
  'habitation-service': 'habitationService',
  'general-service': 'generalService',
  'engine-service': 'engineService',
}

// Some types have a text variant chosen by the payload.
function messageKey(type: string, payload: Record<string, unknown>): string | undefined {
  const key = MESSAGE_KEYS[type]
  if (type === 'compliance_expired' && payload.blocks === true) return 'complianceExpiredBlocking'
  if (type === 'plan_trial') return payload.stage === 'grace' ? 'planTrialGrace' : payload.stage === '1d' ? 'planTrial1d' : 'planTrial7d'
  if (type === 'vehicle_issue_reported' && !payload.item_label) return 'vehicleIssueReportedPlain'
  if (type === 'time_off_decided') return payload.approved === false ? 'timeOffDeclined' : 'timeOffApproved'
  if (type === 'manager_needed') return payload.reason === 'contract' ? 'managerNeededContract' : 'managerNeededDriver'
  if (type === 'guest_report') {
    if (payload.kind === 'self_return') return 'guestReportSelfReturn'
    if (payload.kind === 'lost_item') return 'guestReportLost'
    return payload.urgency === 'need_help' ? 'guestReportUrgent' : 'guestReport'
  }
  return key
}

/** Text of a queued push in the device's language. */
export async function buildMessage(type: string, payload: Record<string, unknown>, locale: string, dedupeTag: string): Promise<PushMessage> {
  const loc = safeLocale(locale)
  const t = await getTranslations({ locale: loc, namespace: 'push' })
  const path = typeof payload.path === 'string' && payload.path.startsWith('/staff/') ? payload.path : '/staff/operations'
  const str = (k: string) => (typeof payload[k] === 'string' ? (payload[k] as string) : '')

  const key = messageKey(type, payload)
  if (key) {
    const fmtDate = (d: string) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d.slice(0, 10)}T00:00:00Z`))
    const dates = [str('pickup_date'), str('return_date')].filter(Boolean).map(fmtDate).join(' – ')
    // 244: an assigned job's time window, in the company's zone ("Fri 3 May, 10:00–13:00").
    const zoned = (iso: string, opts: Intl.DateTimeFormatOptions) => {
      try { return new Intl.DateTimeFormat(loc, { ...opts, hourCycle: 'h23', timeZone: str('tz') || 'UTC' }).format(new Date(iso)) }
      catch { return new Intl.DateTimeFormat(loc, { ...opts, hourCycle: 'h23', timeZone: 'UTC' }).format(new Date(iso)) }
    }
    const start = str('planned_at') ? zoned(str('planned_at'), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : ''
    // 245: a van problem has a planned time only, no window end.
    const window = start && str('window_end')
      ? `${start}–${zoned(str('window_end'), { hour: '2-digit', minute: '2-digit' })}`
      : start
    let doc = str('type_name')
    const docKey = SYSTEM_DOC_KEYS[str('type_slug')]
    if (payload.is_system === true && docKey) {
      const tDoc = await getTranslations({ locale: loc, namespace: 'vehicleDetail.compliance.systemTypes' })
      doc = tDoc(docKey)
    }
    return {
      title: t(`${key}.title`),
      body: t(`${key}.body`, {
        booking: str('booking_number'), vehicle: str('vehicle_name'), customer: str('customer_name'),
        guest: str('guest_name'), dates, doc, item: str('item_label'),
        date: str('expiry_date') ? fmtDate(str('expiry_date')) : '',
        number: str('number'), window,
        job: str('job_type') === 'problem' ? t('jobTypeProblem', { title: str('title') }) : str('job_type') === 'mechanical' ? t('jobTypeMechanical') : t('jobTypeCleaning'),
        amount: typeof payload.amount === 'number' || typeof payload.amount === 'string'
          ? new Intl.NumberFormat(loc, { style: 'currency', currency: str('currency') || 'EUR' }).format(Number(payload.amount)) : '',
      }),
      url: `/${loc}${path}`,
      tag: dedupeTag,
    }
  }
  return { title: 'CamperFlow', body: '', url: `/${loc}${path}`, tag: dedupeTag }
}

export async function testMessage(locale: string): Promise<PushMessage> {
  const loc = safeLocale(locale)
  const t = await getTranslations({ locale: loc, namespace: 'push' })
  return { title: t('test.title'), body: t('test.body'), url: `/${loc}/staff/settings/notifications`, tag: 'camperflow-test' }
}

// Push notifications PR 4: guest pushes. The title is the company's name; the tap link carries
// the guest's own booking number and token (handed out by claim_guest_push_batch, never stored
// in the queue).
const GUEST_MESSAGE_KEYS: Record<string, string> = {
  guest_checkin_reminder: 'guestCheckinReminder',
  guest_pickup_tomorrow: 'guestPickupTomorrow',
  guest_return_tomorrow: 'guestReturnTomorrow',
  guest_staff_reply: 'guestStaffReply',
}

export async function buildGuestMessage(
  type: string, payload: Record<string, unknown>, locale: string,
  guest: { code: string; token: string; companyName: string }, tag: string,
): Promise<PushMessage> {
  const loc = safeLocale(locale)
  const t = await getTranslations({ locale: loc, namespace: 'push' })
  const str = (k: string) => (typeof payload[k] === 'string' ? (payload[k] as string) : '')
  const tz = str('tz') || 'UTC'
  const when = (iso: string, opts: Intl.DateTimeFormatOptions) => {
    if (!iso) return ''
    try { return new Intl.DateTimeFormat(loc, { ...opts, timeZone: tz }).format(new Date(iso)) }
    catch { return new Intl.DateTimeFormat(loc, { ...opts, timeZone: 'UTC' }).format(new Date(iso)) }
  }
  const q = `code=${encodeURIComponent(guest.code)}&token=${encodeURIComponent(guest.token)}`
  const url = payload.link === 'checkin'
    ? `/${loc}/guest/bookings/${encodeURIComponent(guest.code)}/checkin?token=${encodeURIComponent(guest.token)}`
    : payload.link === 'report' ? `/${loc}/guest/report?${q}` : `/${loc}/guest?${q}`

  let key = GUEST_MESSAGE_KEYS[type]
  if (type === 'guest_return_tomorrow' && payload.self_return === true) key = 'guestReturnTomorrowSelf'
  const title = guest.companyName || 'CamperFlow'
  if (!key) return { title, body: '', url, tag }
  return {
    title,
    body: t(`${key}.body`, {
      vehicle: str('vehicle_name'),
      date: when(str('pickup_at'), { weekday: 'short', day: 'numeric', month: 'short' }),
      time: when(str('pickup_at') || str('return_at'), { hour: '2-digit', minute: '2-digit' }),
    }),
    url,
    tag,
  }
}
