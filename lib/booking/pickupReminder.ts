import { blockToken, renderParts, type EmailParts, type OwnTemplate } from '@/lib/guestMessages/templates'
// Pickup reminder e-mail (migration 187): one e-mail a few days before pickup with the trip page
// and, if online check-in is not done yet, the check-in link. Pure helpers; the daily cron
// (/api/cron/pickup-reminders) loads the rows and sends.

const DAY = 86_400_000
const dayMs = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))

/** Whole days from `today` to `pickup` (both company-local YYYY-MM-DD). */
export const daysUntil = (today: string, pickup: string) => Math.round((dayMs(pickup) - dayMs(today)) / DAY)

/**
 * Is the reminder due today? Pickup between tomorrow and `days` ahead, not sent yet, booking
 * confirmed, and not just booked (a booking made in the last 24 hours already got its
 * confirmation e-mail with the same links).
 */
export function pickupReminderDue(i: {
  today: string; pickupDate: string; days: number; status: string; sentAt: string | null; createdAt: string | null; now: number
}): boolean {
  if (i.status !== 'confirmed' || i.sentAt) return false
  const left = daysUntil(i.today, i.pickupDate)
  if (left < 1 || left > Math.min(14, Math.max(1, i.days))) return false
  if (i.createdAt && i.now - Date.parse(i.createdAt) < DAY) return false
  return true
}

export interface PickupReminderInput {
  guestName: string
  companyName: string
  vehicleName: string
  pickupDate: string // formatted for the guest
  pickupTime: string | null
  address: string | null
  phone: string | null
  tripUrl: string
  checkinUrl: string | null
  /** For {booking_code} in the company's own text. */
  bookingNumber?: string | null
  /** 216: the guest's language, for the greeting's name. */
  locale?: string | null
}

type T = (key: string, values?: Record<string, string>) => string

/** The pickup reminder as a template (whole-e-mail editor, 211): when/where, the check-in and trip
 *  links and how to reach the company are locked; the rest is the company's to rewrite. */
export function pickupReminderParts(t: T, i: PickupReminderInput): EmailParts {
  const intro = i.pickupTime
    ? t('introTime', { company: i.companyName, vehicle: i.vehicleName, date: i.pickupDate, time: i.pickupTime })
    : t('intro', { company: i.companyName, vehicle: i.vehicleName, date: i.pickupDate })
  return {
    key: 'pickup_reminder', locale: i.locale ?? null,
    subject: t('subject', { company: '{company_name}', date: '{pickup_date}' }),
    body: [t('greeting', { name: '{customer_name}' }), blockToken('when'), blockToken('checkin'), blockToken('trip'), blockToken('contact'), '{company_name}'].join('\n\n'),
    values: { customer_name: i.guestName, company_name: i.companyName, vehicle_name: i.vehicleName, pickup_date: i.pickupDate, booking_code: i.bookingNumber ?? null },
    blocks: {
      when: i.address ? `${intro}\n${t('address')}: ${i.address}` : intro,
      checkin: i.checkinUrl ? `${t('checkin')}\n${i.checkinUrl}` : null,
      trip: `${t('trip')}\n${i.tripUrl}`,
      contact: i.phone ? t('questionsPhone', { phone: i.phone }) : t('questions'),
    },
  }
}

export function pickupReminderEmail(t: T, i: PickupReminderInput, own?: OwnTemplate): { subject: string; text: string } {
  return renderParts(pickupReminderParts(t, i), own)
}
