// Push notifications PR 1: the notification types the app knows about.
// The database keeps the same list with its defaults (public.notification_types, migration 102);
// this file only holds what the screens need. Later PRs add more types here and in the DB.

export const NOTIFICATION_TYPES = ['missed_handover'] as const
export type NotificationType = (typeof NOTIFICATION_TYPES)[number]

export const AUDIENCES = ['admins', 'managers', 'cleaning', 'mechanical', 'everyone'] as const
export type Audience = (typeof AUDIENCES)[number]

export const DEFAULT_AUDIENCE: Record<NotificationType, Audience[]> = {
  missed_handover: ['admins', 'managers'],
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
