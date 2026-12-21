// Guest messages page (Kevin, 2026-12-21): everything CamperFlow sends a guest, or gets ready for
// staff to send, in one list. The preview of each is built by the same code that sends it
// (lib/guestMessages/preview.ts), so what staff see is what the guest gets.

export const GUEST_MESSAGE_LOCALES = ['sk', 'en', 'cs', 'pl', 'de'] as const
export type GuestMessageLocale = typeof GUEST_MESSAGE_LOCALES[number]

export type GuestMessageChannel = 'email' | 'whatsapp' | 'push'

export const GUEST_MESSAGES = [
  // E-mails CamperFlow sends by itself or when staff press a button.
  { key: 'request_received', channel: 'email' },
  { key: 'request_approved', channel: 'email' },
  { key: 'request_declined', channel: 'email' },
  { key: 'payment_request', channel: 'email' },
  { key: 'payment_reminder', channel: 'email' },
  { key: 'payment_received', channel: 'email' },
  { key: 'invoice', channel: 'email' },
  { key: 'contract_copy', channel: 'email' },
  { key: 'checkin_link', channel: 'email' },
  { key: 'pickup_reminder', channel: 'email' },
  { key: 'voucher_payment', channel: 'email' },
  { key: 'voucher_sent', channel: 'email' },
  // WhatsApp: ready texts staff send from their own phone (edited on Company → Reminders).
  { key: 'wa_pre_arrival', channel: 'whatsapp' },
  { key: 'wa_return_prep', channel: 'whatsapp' },
  { key: 'wa_review_request', channel: 'whatsapp' },
  // Phone notifications to guests who turned them on in their trip page.
  { key: 'push_checkin_reminder', channel: 'push' },
  { key: 'push_pickup_tomorrow', channel: 'push' },
  { key: 'push_return_tomorrow', channel: 'push' },
  { key: 'push_staff_reply', channel: 'push' },
] as const satisfies readonly { key: string; channel: GuestMessageChannel }[]

export type GuestMessageKey = typeof GUEST_MESSAGES[number]['key']

export const isGuestMessageKey = (k: unknown): k is GuestMessageKey =>
  typeof k === 'string' && GUEST_MESSAGES.some((m) => m.key === k)
export const isGuestMessageLocale = (l: unknown): l is GuestMessageLocale =>
  typeof l === 'string' && (GUEST_MESSAGE_LOCALES as readonly string[]).includes(l)
