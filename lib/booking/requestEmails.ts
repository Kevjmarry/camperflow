import { getTranslations } from 'next-intl/server'
import { formatMoney } from '@/lib/booking/pricing'
import { blockToken, renderBody, renderSubject, type BlockValues, type TemplateKey, type TemplateValues } from '@/lib/guestMessages/templates'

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

/** A guest e-mail as CamperFlow writes it, with its placeholders and locked blocks (211). */
export interface EmailParts { key: TemplateKey; subject: string; body: string; values: TemplateValues; blocks: BlockValues }
/** The company's own wording for the guest's language: whole subject/body (211), or the older
 *  own paragraph (203), which goes after the opening lines of CamperFlow's text. */
export interface OwnTemplate { subject?: string | null; body?: string | null; text?: string | null }

export function defaultBodyWithOwn(body: string, own?: string | null): string {
  const extra = own?.trim()
  if (!extra) return body
  const parts = body.split('\n\n')
  const at = parts.length >= 3 ? 2 : Math.max(0, parts.length - 1)
  return [...parts.slice(0, at), extra, ...parts.slice(at)].join('\n\n')
}

export function renderParts(p: EmailParts, own?: OwnTemplate): { subject: string; text: string } {
  const body = own?.body?.trim() ? own.body : defaultBodyWithOwn(p.body, own?.text)
  const subject = own?.subject?.trim() ? own.subject : p.subject
  return { subject: renderSubject(subject, p.values), text: renderBody(p.key, body, p.values, p.blocks) }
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

/** Request received, as a template (whole-e-mail editor, 211): CamperFlow's text with the
 *  placeholders and locked blocks, plus their values for this guest. */
export async function requestReceivedParts(i: RequestEmailInput): Promise<EmailParts> {
  const t = await getTranslations({ locale: i.locale, namespace: 'bookingRequestEmail' })
  const estimate = i.estimatedTotal != null && i.currency ? formatMoney(i.estimatedTotal, i.currency, i.locale) : null
  const pickup = emailDate(i.pickupDate, i.locale), ret = emailDate(i.returnDate, i.locale)
  return {
    key: 'request_received',
    subject: t('subject', { company: '{company_name}' }),
    body: [t('greeting', { name: '{customer_name}' }), t('intro', { company: '{company_name}' }), blockToken('details'), blockToken('hold'), blockToken('terms'), '{company_name}'].join('\n\n'),
    values: { customer_name: i.guestName, company_name: i.companyName, vehicle_name: i.vehicleName, pickup_date: pickup, return_date: ret },
    blocks: {
      details: [`${t('vehicle')}: ${i.vehicleName}`, `${t('pickup')}: ${pickup}`, `${t('return')}: ${ret}`, estimate ? `${t('estimate')}: ${estimate}` : null].filter(Boolean).join('\n'),
      hold: `${t('pending', { company: i.companyName })}\n${t('notConfirmed')}`,
      terms: i.termsTitle ? t('termsAttached', { title: i.termsTitle }) : null,
    },
  }
}

export async function guestRequestEmail(i: RequestEmailInput, own?: OwnTemplate): Promise<{ subject: string; text: string }> {
  return renderParts(await requestReceivedParts(i), own)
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

export async function requestAnswerParts(kind: 'confirmed' | 'declined', i: RequestAnswerInput): Promise<EmailParts> {
  const t = await getTranslations({ locale: i.locale, namespace: 'bookingRequestEmail' })
  const pickup = emailDate(i.pickupDate, i.locale), ret = emailDate(i.returnDate, i.locale)
  const values = { customer_name: i.guestName, company_name: i.companyName, vehicle_name: i.vehicleName, pickup_date: pickup, return_date: ret, booking_code: i.bookingNumber ?? '' }
  if (kind === 'declined') {
    return {
      key: 'request_declined',
      subject: t('declinedSubject', { company: '{company_name}' }),
      body: [t('greeting', { name: '{customer_name}' }),
        t('declinedIntro', { company: '{company_name}', vehicle: '{vehicle_name}', pickup: '{pickup_date}', return: '{return_date}' }),
        blockToken('note'), t('declinedOutro'), '{company_name}'].join('\n\n'),
      values, blocks: { note: i.note ?? null },
    }
  }
  const price = i.finalPrice != null && i.currency ? formatMoney(i.finalPrice, i.currency, i.locale) : null
  return {
    key: 'request_approved',
    subject: t('confirmedSubject', { company: '{company_name}' }),
    body: [t('greeting', { name: '{customer_name}' }), t('confirmedIntro', { company: '{company_name}' }), blockToken('details'), blockToken('note'), blockToken('checkin'),
      t('confirmedOutro', { company: '{company_name}' }), '{company_name}'].join('\n\n'),
    values,
    blocks: {
      details: [i.bookingNumber ? `${t('bookingNumber')}: ${i.bookingNumber}` : null, `${t('vehicle')}: ${i.vehicleName}`, `${t('pickup')}: ${pickup}`,
        `${t('return')}: ${ret}`, price ? `${t('price')}: ${price}` : null].filter(Boolean).join('\n'),
      note: i.note ?? null,
      checkin: i.checkinUrl ? `${t('checkinCta')}\n${i.checkinUrl}` : null,
    },
  }
}

export async function guestConfirmedEmail(i: RequestAnswerInput, own?: OwnTemplate): Promise<{ subject: string; text: string }> {
  return renderParts(await requestAnswerParts('confirmed', i), own)
}

export async function guestDeclinedEmail(i: RequestAnswerInput, own?: OwnTemplate): Promise<{ subject: string; text: string }> {
  return renderParts(await requestAnswerParts('declined', i), own)
}
