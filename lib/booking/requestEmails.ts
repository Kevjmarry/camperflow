import { getTranslations } from 'next-intl/server'
import { formatMoney } from '@/lib/booking/pricing'

// Booking system PR 4: the two emails sent when a guest submits a booking request.
// The company email is in English (like the existing enquiry email); the guest email is in
// the guest's language.

export interface RequestEmailInput {
  companyName: string
  vehicleName: string
  pickupDate: string
  returnDate: string
  guestName: string
  guestEmail: string
  guestPhone?: string | null
  message?: string | null
  estimatedTotal?: number | null
  currency?: string | null
  locale: string
  source: string
}

export function companyRequestEmail(i: RequestEmailInput): { subject: string; text: string } {
  const estimate = i.estimatedTotal != null && i.currency ? formatMoney(i.estimatedTotal, i.currency, 'en') : null
  const lines = [
    `New booking request via the ${i.companyName} booking widget`,
    '',
    'The dates are held for 48 hours. Please confirm or decline the request in CamperFlow.',
    '',
    '── Guest ─────────────────────────────────────',
    `Name:     ${i.guestName}`,
    `Email:    ${i.guestEmail}`,
    i.guestPhone ? `Phone:    ${i.guestPhone}` : null,
    `Language: ${i.locale}`,
    '',
    '── Request ───────────────────────────────────',
    `Vehicle:  ${i.vehicleName}`,
    `Pickup:   ${i.pickupDate}`,
    `Return:   ${i.returnDate}`,
    estimate ? `Estimate: ${estimate} (incl. VAT, as shown to the guest)` : null,
    i.message ? `\nMessage:\n${i.message}` : null,
    '',
    '── Source ────────────────────────────────────',
    `Widget:   ${i.source}`,
  ].filter((l): l is string => l !== null)
  return { subject: `New booking request from ${i.guestName} – ${i.vehicleName}`, text: lines.join('\n') }
}

export async function guestRequestEmail(i: RequestEmailInput): Promise<{ subject: string; text: string }> {
  const t = await getTranslations({ locale: i.locale, namespace: 'bookingRequestEmail' })
  const estimate = i.estimatedTotal != null && i.currency ? formatMoney(i.estimatedTotal, i.currency, i.locale) : null
  const lines = [
    t('greeting', { name: i.guestName }),
    '',
    t('intro', { company: i.companyName }),
    '',
    `${t('vehicle')}: ${i.vehicleName}`,
    `${t('pickup')}: ${i.pickupDate}`,
    `${t('return')}: ${i.returnDate}`,
    estimate ? `${t('estimate')}: ${estimate}` : null,
    '',
    t('pending', { company: i.companyName }),
    t('notConfirmed'),
    '',
    i.companyName,
  ].filter((l): l is string => l !== null)
  return { subject: t('subject', { company: i.companyName }), text: lines.join('\n') }
}
