import { getTranslations } from 'next-intl/server'
import { formatMoney } from '@/lib/booking/pricing'

/** A trip date for an email (EpicVans, 2026-12-22): Slovak/Czech "1. 3. 2027", others "1 March 2027". */
export function emailDate(iso: string, locale: string): string {
  const d = new Date(`${iso.slice(0, 10)}T12:00:00Z`)
  if (Number.isNaN(d.getTime())) return iso
  const numeric = locale === 'sk' || locale === 'cs'
  return d.toLocaleDateString(locale === 'en' ? 'en-GB' : locale, numeric ? { day: 'numeric', month: 'numeric', year: 'numeric', timeZone: 'UTC' }
    : { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** The guest's T&C PDF as attached: "<Company> – <Terms> <version>.pdf", in the guest's language. */
export function termsFileName(companyName: string, termsWord: string, title: string): string {
  const clean = (x: string) => x.replace(/[^\p{L}\p{N} ._-]/gu, '').replace(/\s+/g, ' ').trim()
  return `${[clean(companyName), clean(termsWord), clean(title)].filter(Boolean).join(' – ') || 'terms'}.pdf`
}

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
  /** Link to the staff Requests page (PR 6). */
  inboxUrl?: string | null
  /** T&C the guest accepted (migration 105); the PDF is attached to the guest email. */
  termsTitle?: string | null
  termsVersion?: number | null
  /** Staff email (EpicVans, 2026-12-22): who travels and what was chosen, so the request can be checked from the email. */
  adults?: number | null
  children?: number | null
  /** Package, its parts taken and extras, as priced for the guest (amount null = included). */
  items?: { kind: 'package' | 'part' | 'extra'; name: string; quantity?: number | null; amount?: number | null }[]
}

export function companyRequestEmail(i: RequestEmailInput): { subject: string; text: string } {
  const estimate = i.estimatedTotal != null && i.currency ? formatMoney(i.estimatedTotal, i.currency, 'en') : null
  const lines = [
    `New booking request via the ${i.companyName} booking widget`,
    '',
    'The dates are held for 48 hours. Please confirm or decline the request in CamperFlow.',
    i.inboxUrl ? `Open in CamperFlow: ${i.inboxUrl}` : null,
    '',
    '── Guest ─────────────────────────────────────',
    `Name:     ${i.guestName}`,
    `Email:    ${i.guestEmail}`,
    i.guestPhone ? `Phone:    ${i.guestPhone}` : null,
    `Language: ${i.locale}`,
    '',
    '── Request ───────────────────────────────────',
    `Vehicle:  ${i.vehicleName}`,
    `Pickup:   ${emailDate(i.pickupDate, 'en')}`,
    `Return:   ${emailDate(i.returnDate, 'en')}`,
    i.adults != null ? `Guests:   ${i.adults} adult${i.adults === 1 ? '' : 's'}${i.children ? `, ${i.children} child${i.children === 1 ? '' : 'ren'}` : ''}` : null,
    ...staffItems(i),
    estimate ? `Estimate: ${estimate} (incl. VAT, as shown to the guest)` : null,
    i.message ? `\nMessage:\n${i.message}` : null,
    '',
    '── Source ────────────────────────────────────',
    `Widget:   ${i.source}`,
  ].filter((l): l is string => l !== null)
  return { subject: `New booking request from ${i.guestName} – ${i.vehicleName}`, text: lines.join('\n') }
}

function staffItems(i: RequestEmailInput): string[] {
  const money = (a: number | null | undefined) => (a != null && i.currency ? formatMoney(a, i.currency, 'en') : null)
  const out: string[] = []
  for (const it of i.items ?? []) {
    const qty = it.quantity && it.quantity > 1 ? ` ×${it.quantity}` : ''
    const price = it.amount != null && it.amount > 0 ? ` – ${money(it.amount)}` : it.kind === 'part' ? ' (included)' : ''
    const label = it.kind === 'package' ? 'Package:  ' : it.kind === 'part' ? '          + ' : 'Extra:    '
    out.push(`${label}${it.name}${qty}${price}`)
  }
  return out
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
    `${t('pickup')}: ${emailDate(i.pickupDate, i.locale)}`,
    `${t('return')}: ${emailDate(i.returnDate, i.locale)}`,
    estimate ? `${t('estimate')}: ${estimate}` : null,
    '',
    t('pending', { company: i.companyName }),
    t('notConfirmed'),
    i.termsTitle ? `
${t('termsAttached', { title: i.termsTitle })}` : null,
    '',
    i.companyName,
  ].filter((l): l is string => l !== null)
  return { subject: t('subject', { company: i.companyName }), text: lines.join('\n') }
}

// ── PR 6: staff answered the request ─────────────────────────────────────────

export interface RequestAnswerInput {
  companyName: string
  vehicleName: string
  pickupDate: string
  returnDate: string
  guestName: string
  locale: string
  note?: string | null
  /** Confirm only. */
  finalPrice?: number | null
  currency?: string | null
  bookingNumber?: string | null
  /** Online check-in link (migration 106), when the company has Digital contracts. */
  checkinUrl?: string | null
}

export async function guestConfirmedEmail(i: RequestAnswerInput): Promise<{ subject: string; text: string }> {
  const t = await getTranslations({ locale: i.locale, namespace: 'bookingRequestEmail' })
  const price = i.finalPrice != null && i.currency ? formatMoney(i.finalPrice, i.currency, i.locale) : null
  const lines = [
    t('greeting', { name: i.guestName }),
    '',
    t('confirmedIntro', { company: i.companyName }),
    '',
    i.bookingNumber ? `${t('bookingNumber')}: ${i.bookingNumber}` : null,
    `${t('vehicle')}: ${i.vehicleName}`,
    `${t('pickup')}: ${emailDate(i.pickupDate, i.locale)}`,
    `${t('return')}: ${emailDate(i.returnDate, i.locale)}`,
    price ? `${t('price')}: ${price}` : null,
    i.note ? `\n${i.note}` : null,
    i.checkinUrl ? `\n${t('checkinCta')}\n${i.checkinUrl}` : null,
    '',
    t('confirmedOutro', { company: i.companyName }),
    '',
    i.companyName,
  ].filter((l): l is string => l !== null)
  return { subject: t('confirmedSubject', { company: i.companyName }), text: lines.join('\n') }
}

export async function guestDeclinedEmail(i: RequestAnswerInput): Promise<{ subject: string; text: string }> {
  const t = await getTranslations({ locale: i.locale, namespace: 'bookingRequestEmail' })
  const lines = [
    t('greeting', { name: i.guestName }),
    '',
    t('declinedIntro', { company: i.companyName, vehicle: i.vehicleName, pickup: emailDate(i.pickupDate, i.locale), return: emailDate(i.returnDate, i.locale) }),
    i.note ? `\n${i.note}` : null,
    '',
    t('declinedOutro'),
    '',
    i.companyName,
  ].filter((l): l is string => l !== null)
  return { subject: t('declinedSubject', { company: i.companyName }), text: lines.join('\n') }
}
