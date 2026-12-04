import { getTranslations } from 'next-intl/server'

// Online check-in (migration 106): the email with the guest's check-in link, in their language.

export async function checkinLinkEmail(i: {
  locale: string
  guestName: string
  companyName: string
  bookingNumber: string
  pickupDate: string | null
  url: string
}): Promise<{ subject: string; text: string }> {
  const t = await getTranslations({ locale: i.locale, namespace: 'checkinEmail' })
  const lines = [
    t('greeting', { name: i.guestName || '' }).replace(/\s+,/, ','),
    '',
    t('intro', { company: i.companyName, booking: i.bookingNumber }),
    i.pickupDate ? t('pickup', { date: i.pickupDate }) : null,
    '',
    t('cta'),
    i.url,
    '',
    t('outro'),
    '',
    i.companyName,
  ].filter((l): l is string => l !== null)
  return { subject: t('subject', { company: i.companyName }), text: lines.join('\n') }
}
