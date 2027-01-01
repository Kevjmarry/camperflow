// Push notifications PR 1: the notification types the app knows about.
// The database keeps the same list with its defaults (public.notification_types, migration 102);
// this file only holds what the screens need. Later PRs add more types here and in the DB.

export const NOTIFICATION_TYPES = [
  'new_booking_request',
  'request_expiring',
  'handover_tomorrow',
  'missed_handover',
  'return_today',
  'overdue_return',
  'booking_cancelled',
  'compliance_due_soon',
  'compliance_expired',
  'vehicle_issue_reported',
  'guest_report',
  'guest_message',
  'contract_unsigned',
  'balance_due',
  'checkin_done',
  'plan_trial',
  'payment_received',
  'payment_overdue',
  'staff_time_off',
  'voucher_ordered',
  'voucher_expiring',
  'job_open',
  'job_time_beaten',
  'job_replaced',
  'job_back',
  'job_unclaimed',
  'job_dropped',
  'job_assigned',
  'job_to_assign',
  'time_off_decided',
  'time_off_cancelled',
  'pay_recorded',
  'manager_needed',
] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

// Settings audit (2026-12-23): the Notifications page shows the types in these topic groups.
// Every type is in exactly one group (checked by tests/e2e/flows/notifications-groups.spec.ts).
export const NOTIFICATION_GROUPS = {
  bookings: ['new_booking_request', 'request_expiring', 'booking_cancelled', 'contract_unsigned', 'checkin_done'],
  handovers: ['handover_tomorrow', 'missed_handover', 'return_today', 'overdue_return', 'manager_needed'],
  payments: ['balance_due', 'payment_received', 'payment_overdue', 'voucher_ordered', 'voucher_expiring'],
  vans: ['compliance_due_soon', 'compliance_expired', 'vehicle_issue_reported', 'guest_report', 'guest_message'],
  team: ['staff_time_off', 'plan_trial', 'job_open', 'job_time_beaten', 'job_replaced', 'job_back', 'job_unclaimed', 'job_dropped', 'job_assigned', 'job_to_assign', 'time_off_decided', 'time_off_cancelled', 'pay_recorded'],
} as const satisfies Record<string, readonly NotificationType[]>
export type NotificationGroup = keyof typeof NOTIFICATION_GROUPS
export const NOTIFICATION_GROUP_KEYS = Object.keys(NOTIFICATION_GROUPS) as NotificationGroup[]

export const AUDIENCES = ['admins', 'managers', 'cleaning', 'mechanical', 'everyone'] as const
export type Audience = (typeof AUDIENCES)[number]

export const DEFAULT_AUDIENCE: Record<NotificationType, Audience[]> = {
  missed_handover: ['admins', 'managers'],
  new_booking_request: ['admins', 'managers'],
  request_expiring: ['admins', 'managers'],
  handover_tomorrow: ['cleaning', 'managers'],
  return_today: ['cleaning', 'mechanical'],
  overdue_return: ['admins', 'managers'],
  booking_cancelled: ['admins', 'managers', 'cleaning'],
  compliance_due_soon: ['admins', 'managers', 'mechanical'],
  compliance_expired: ['admins', 'managers'],
  vehicle_issue_reported: ['managers', 'mechanical'],
  guest_report: ['admins', 'managers'],
  guest_message: ['admins', 'managers'],
  contract_unsigned: ['admins', 'managers'],
  balance_due: ['admins', 'managers'],
  checkin_done: ['admins', 'managers'],
  plan_trial: ['admins', 'managers'],
  payment_received: ['admins', 'managers'],
  payment_overdue: ['admins', 'managers'],
  staff_time_off: ['admins', 'managers'],
  voucher_ordered: ['admins', 'managers'],
  voucher_expiring: ['admins', 'managers'],
  // 239: My jobs (job_time_beaten goes to the one person whose time was beaten).
  job_open: ['cleaning', 'mechanical'],
  job_time_beaten: ['cleaning', 'mechanical'],
  // 242: to the one person who lost the place / got it back.
  job_replaced: ['cleaning', 'mechanical'],
  job_back: ['cleaning', 'mechanical'],
  job_unclaimed: ['cleaning', 'managers'],
  job_dropped: ['admins', 'managers'],
  // 244: an assigned job goes to its one person; a job to give out goes to the managers.
  job_assigned: ['cleaning', 'mechanical'],
  job_to_assign: ['admins', 'managers'],
  // 249 + 250: answers go to the one person; cancelled time off and a stuck handover go to the managers.
  time_off_decided: ['cleaning', 'mechanical'],
  time_off_cancelled: ['admins', 'managers'],
  pay_recorded: ['cleaning', 'mechanical'],
  manager_needed: ['admins', 'managers'],
}

// Push notifications PR 4: guest pushes (migration 127). Guests opt in per device on their trip
// page; the company switches each type on or off (no audience).
export const GUEST_NOTIFICATION_TYPES = [
  'guest_checkin_reminder',
  'guest_pickup_tomorrow',
  'guest_return_tomorrow',
  'guest_staff_reply',
] as const
export type GuestNotificationType = (typeof GUEST_NOTIFICATION_TYPES)[number]

/** A queued guest push as handed out by claim_guest_push_batch(). */
export interface ClaimedGuestPush {
  id: string
  type: string
  payload: Record<string, unknown>
  code: string
  token: string
  company_name: string
  devices: { id: string; endpoint: string; p256dh: string; auth: string; locale: string }[]
}

/** A queued push as handed out by claim_push_batch(). */
export interface ClaimedPush {
  id: string
  type: string
  payload: Record<string, unknown>
  devices: { id: string; endpoint: string; p256dh: string; auth: string; locale: string }[]
}

// Same rule as register_push_subscription() in the DB: only real browser push services.
const PUSH_HOST_RE = /^https:\/\/(fcm\.googleapis\.com|([a-z0-9-]+\.)*push\.apple\.com|([a-z0-9-]+\.)*push\.services\.mozilla\.com|([a-z0-9-]+\.)*notify\.windows\.com)\//

export function isPushServiceEndpoint(endpoint: string): boolean {
  return PUSH_HOST_RE.test(endpoint)
}
