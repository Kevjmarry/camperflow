import type { SupabaseClient } from '@supabase/supabase-js'

// Guest messages page, part 2 (migration 203): per company and guest e-mail, the company's own text
// in each guest language and a "Send automatically" switch. No row = on, no own text.

export type EmailKey =
  | 'request_received' | 'request_approved' | 'request_declined'
  | 'payment_request' | 'payment_reminder' | 'payment_received' | 'invoice'
  | 'contract_copy' | 'checkin_link' | 'pickup_reminder' | 'voucher_payment' | 'voucher_sent'

/** E-mails CamperFlow sends by itself; only these can be switched off (DB check in 203). */
export const SWITCHABLE: readonly EmailKey[] = [
  'request_received', 'request_approved', 'request_declined', 'payment_request',
  'payment_received', 'contract_copy', 'voucher_payment', 'voucher_sent',
]

export const OWN_TEXT_MAX = 1000
export const OWN_TEXT_LOCALES = ['sk', 'en', 'cs', 'pl', 'de'] as const

export interface GuestMessageSetting {
  autoSend: boolean; text: string | null
  /** Whole-e-mail editor (211): the company's subject and body in this language, if it wrote them. */
  subject?: string | null; body?: string | null
}

const textColumn = (locale: string) => {
  const l = (locale || '').slice(0, 2).toLowerCase()
  return (OWN_TEXT_LOCALES as readonly string[]).includes(l) ? `text_${l}` : null
}

/** The company's setting for one e-mail in the guest's language (staff session under RLS, or the
 *  service client of a job that already uses it). A failed read never stops an e-mail: defaults. */
export async function loadGuestMessageSetting(
  supabase: SupabaseClient, companyId: string, key: EmailKey, locale: string,
): Promise<GuestMessageSetting> {
  try {
    const { data, error } = await supabase.from('guest_message_settings').select('*')
      .eq('company_id', companyId).eq('message_key', key).maybeSingle()
    if (error || !data) return { autoSend: true, text: null }
    const col = textColumn(locale)
    const row = data as Record<string, unknown>
    const read = (c: string | null) => (c ? String(row[c] ?? '').trim() : '') || null
    const l = col ? col.slice(5) : null
    return { autoSend: data.auto_send !== false, text: read(col), subject: read(l && `subject_${l}`), body: read(l && `body_${l}`) }
  } catch {
    return { autoSend: true, text: null }
  }
}

/** Placeholders a company may use in its own text. */
export const OWN_TEXT_PLACEHOLDERS = ['customer_name', 'vehicle_name', 'pickup_date', 'return_date', 'booking_code', 'company_name'] as const
export type OwnTextValues = Partial<Record<typeof OWN_TEXT_PLACEHOLDERS[number], string | null>>

export function fillOwnText(own: string, values: OwnTextValues): string {
  return own.replace(/\{(customer_name|vehicle_name|pickup_date|return_date|booking_code|company_name)\}/g, (_, k: keyof OwnTextValues) => values[k] ?? '')
}

/**
 * The company's own text goes in one fixed place: as its own paragraph after the opening lines
 * (greeting + first paragraph). Short e-mails without that get it before the sign-off.
 */
export function withOwnText<T extends { text: string }>(mail: T, own: string | null | undefined, values: OwnTextValues = {}): T {
  const extra = own?.trim() ? fillOwnText(own.trim(), values).trim() : ''
  if (!extra) return mail
  const parts = mail.text.split('\n\n')
  const at = parts.length >= 3 ? 2 : Math.max(0, parts.length - 1)
  return { ...mail, text: [...parts.slice(0, at), extra, ...parts.slice(at)].join('\n\n') }
}
