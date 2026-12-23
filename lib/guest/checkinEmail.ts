import { blockToken, renderParts, type EmailParts, type OwnTemplate } from '@/lib/guestMessages/templates'
import { getTranslations } from 'next-intl/server'

// Online check-in (migration 106): the email with the guest's check-in link, in their language.

export interface CheckinEmailInput {
  locale: string
  guestName: string
  companyName: string
  bookingNumber: string
  pickupDate: string | null
  url: string
}

/** The check-in link e-mail as a template (whole-e-mail editor, 211): the pickup line and the link are locked. */
export async function checkinLinkParts(i: CheckinEmailInput): Promise<EmailParts> {
  const t = await getTranslations({ locale: i.locale, namespace: 'checkinEmail' })
  return {
    key: 'checkin_link', locale: i.locale,
    subject: t('subject', { company: '{company_name}' }),
    body: [t('greeting', { name: '{customer_name}' }), t('intro', { company: '{company_name}', booking: '{booking_code}' }),
      blockToken('pickup'), blockToken('checkin'), t('outro'), '{company_name}'].join('\n\n'),
    values: { customer_name: i.guestName, company_name: i.companyName, booking_code: i.bookingNumber, pickup_date: i.pickupDate },
    blocks: { pickup: i.pickupDate ? t('pickup', { date: i.pickupDate }) : null, checkin: `${t('cta')}\n${i.url}` },
  }
}

export async function checkinLinkEmail(i: CheckinEmailInput, own?: OwnTemplate): Promise<{ subject: string; text: string }> {
  const out = renderParts(await checkinLinkParts(i), own)
  // A missing name leaves "Hello ," : tidy it as before.
  return { ...out, text: out.text.replace(/^(.*?)\s+,/, '$1,') }
}
