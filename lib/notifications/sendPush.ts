import webpush from 'web-push'
import { getTranslations } from 'next-intl/server'
import { isPushServiceEndpoint } from './types'

// Push notifications PR 1: sends one push to one device with web-push (VAPID).
// Server-only. Keys come from Vercel env: NEXT_PUBLIC_VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.

const LOCALES = ['en', 'de', 'sk', 'pl', 'cs']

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
}

/** Text of a queued push in the device's language. */
export async function buildMessage(type: string, payload: Record<string, unknown>, locale: string, dedupeTag: string): Promise<PushMessage> {
  const loc = safeLocale(locale)
  const t = await getTranslations({ locale: loc, namespace: 'push' })
  const path = typeof payload.path === 'string' && payload.path.startsWith('/staff/') ? payload.path : '/staff/operations'
  const str = (k: string) => (typeof payload[k] === 'string' ? (payload[k] as string) : '')

  const key = MESSAGE_KEYS[type]
  if (key) {
    const dates = [str('pickup_date'), str('return_date')].filter(Boolean)
      .map((d) => new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`)))
      .join(' – ')
    return {
      title: t(`${key}.title`),
      body: t(`${key}.body`, {
        booking: str('booking_number'), vehicle: str('vehicle_name'), customer: str('customer_name'),
        guest: str('guest_name'), dates,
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
