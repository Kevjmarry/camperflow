import type { SupabaseClient } from '@supabase/supabase-js'
import { getTranslations } from 'next-intl/server'
import { requestReceivedParts, requestAnswerParts } from '@/lib/booking/requestEmails'
import { renderParts, defaultBodyWithOwn, type BlockValues, type EmailParts, type TemplateKey, type TemplateValues } from './templates'
import { pickupReminderParts } from '@/lib/booking/pickupReminder'
import { checkinLinkParts } from '@/lib/guest/checkinEmail'
import { checkinUrl } from '@/lib/guest/checkin'
import { signedContractParts } from '@/lib/contracts/audit'
import { paymentRequestParts, paymentReceivedParts, invoiceParts, guestPortalUrl, type PaymentContext, type PaymentRow } from '@/lib/payments/server'
import { TERMS_COLUMNS, termsFrom } from '@/lib/payments/terms'
import { loadVoucherCompany, voucherPaymentParts, voucherParts, type VoucherRow } from '@/lib/vouchers/server'
import { buildGuestMessage } from '@/lib/notifications/sendPush'
import { reminderMessage } from '@/lib/whatsapp/reminderDefaults'
import { replaceTemplatePlaceholders } from '@/lib/whatsapp/replaceTemplatePlaceholders'
import type { GuestMessageKey, GuestMessageLocale } from './catalog'
import { loadGuestMessageSetting, withOwnText, type EmailKey, type OwnTextValues } from './settings'

// Guest messages page (2026-12-21): a message as the guest would get it, built by the same
// functions that send it, from a sample booking of the company's own van. Reads only the caller's
// own company (staff session, RLS); nothing is sent or stored.

export interface GuestMessagePreview {
  subject: string | null
  text: string
  /** WhatsApp: the company's own text is used (else CamperFlow's ready one). */
  own?: boolean
  /** Something the message needs is not set up (e.g. no review text). */
  missing?: 'review_text' | null
  /** E-mails: the text without the company's own text, and the sample values for its
   *  placeholders, so the page can show a text being typed in place before it is saved. */
  baseText?: string
  ownValues?: OwnTextValues
  /** Whole-e-mail editor (211): CamperFlow's text (with the company's older own paragraph in it),
   *  the company's saved text, and the sample values and blocks, for the editor's live view. */
  template?: {
    key: TemplateKey; defaultSubject: string; defaultBody: string
    subject: string | null; body: string | null; values: TemplateValues; blocks: BlockValues
  }
}

const SAMPLE_NAMES: Record<GuestMessageLocale, string> = {
  sk: 'Jana Nováková', cs: 'Jana Nováková', en: 'Anna Smith', pl: 'Anna Kowalska', de: 'Anna Müller',
}
const SAMPLE_CODE = 'SAMPLE-1042'
const SAMPLE_TOKEN = 'sample-token'

const iso = (daysAhead: number) => new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10)

const EMAIL_KEYS: readonly string[] = ['request_received', 'request_approved', 'request_declined', 'payment_request', 'payment_reminder',
  'payment_received', 'invoice', 'contract_copy', 'checkin_link', 'pickup_reminder', 'voucher_payment', 'voucher_sent']

/** The preview with the company's own text (203) where the real e-mail would have it. */
export async function buildGuestMessagePreview(
  supabase: SupabaseClient, companyId: string, key: GuestMessageKey, locale: GuestMessageLocale, origin: string,
): Promise<GuestMessagePreview> {
  const base = await buildBase(supabase, companyId, key, locale, origin)
  if (base.parts) {
    const { parts, ...rest } = base
    const own = await loadGuestMessageSetting(supabase, companyId, key as EmailKey, locale)
    return {
      ...rest, ...renderParts(parts, { subject: own.subject, body: own.body, text: own.text }),
      template: {
        key: parts.key, defaultSubject: parts.subject, defaultBody: defaultBodyWithOwn(parts.body, own.text),
        subject: own.subject ?? null, body: own.body ?? null, values: parts.values, blocks: parts.blocks,
      },
    }
  }
  if (!EMAIL_KEYS.includes(key) || base.missing) return base
  const [own, { data: s }, { data: c }] = await Promise.all([
    loadGuestMessageSetting(supabase, companyId, key as EmailKey, locale),
    supabase.from('company_settings').select('name').eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('name').eq('id', companyId).maybeSingle(),
  ])
  const companyName = String(s?.name ?? '').trim() || String(c?.name ?? '')
  const ownValues: OwnTextValues = { customer_name: SAMPLE_NAMES[locale], booking_code: SAMPLE_CODE, pickup_date: iso(21), return_date: iso(28), company_name: companyName }
  return { ...withOwnText(base, own.text, ownValues), baseText: base.text, ownValues }
}

async function buildBase(
  supabase: SupabaseClient, companyId: string, key: GuestMessageKey, locale: GuestMessageLocale, origin: string,
): Promise<GuestMessagePreview & { parts?: EmailParts }> {
  const [{ data: s }, { data: c }, { data: vans }] = await Promise.all([
    supabase.from('company_settings')
      .select(`${TERMS_COLUMNS}, company_timezone, contact_phone, map_link, pickup_time, widget_vehicle_ids, pre_arrival_whatsapp_template, return_prep_whatsapp_template, review_request_whatsapp_template, request_hold_hours`)
      .eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('name, email, address').eq('id', companyId).maybeSingle(),
    supabase.from('vehicles').select('id, name').eq('company_id', companyId).eq('lifecycle_status', 'active').order('name'),
  ])
  const settings = (s ?? {}) as Record<string, unknown>
  const str = (v: unknown) => String(v ?? '').trim()
  const companyName = str(settings.name) || str(c?.name)
  const listed = (settings.widget_vehicle_ids ?? []) as string[]
  const van = (vans ?? []).find((v) => listed.includes(v.id as string)) ?? (vans ?? [])[0]
  const vehicleName = str(van?.name) || 'Camper'
  const currency = str(settings.booking_currency) || 'EUR'
  const tz = str(settings.company_timezone) || 'UTC'
  const guestName = SAMPLE_NAMES[locale]
  const pickup = iso(21), ret = iso(28)
  const tripUrl = guestPortalUrl(origin, locale, SAMPLE_CODE, SAMPLE_TOKEN)
  const longDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { dateStyle: 'long', timeZone: 'UTC' })
  const total = 1200

  switch (key) {
    case 'request_received':
    {
      const parts = await requestReceivedParts({
        companyName, vehicleName, pickupDate: pickup, returnDate: ret, guestName, guestEmail: 'guest@example.com',
        estimatedTotal: total, currency, locale, source: 'widget', termsTitle: null,
        holdHours: Number(settings.request_hold_hours) || 48,
      })
      return { ...renderParts(parts), parts }
    }
    case 'request_approved':
    case 'request_declined': {
      const input = { companyName, vehicleName, pickupDate: pickup, returnDate: ret, guestName, locale, note: null, finalPrice: total, currency, bookingNumber: SAMPLE_CODE, checkinUrl: checkinUrl(origin, locale, SAMPLE_CODE, SAMPLE_TOKEN) }
      const parts = await requestAnswerParts(key === 'request_approved' ? 'confirmed' : 'declined', input)
      return { ...renderParts(parts), parts }
    }
    case 'payment_request':
    case 'payment_reminder':
    case 'payment_received':
    case 'invoice': {
      const terms = termsFrom(settings)
      const payment: PaymentRow = {
        id: 'sample', company_id: companyId, booking_id: 'sample', number: 'PF-0001', kind: 'first', method: 'transfer',
        amount: total / 2, currency, due_date: iso(5), status: key === 'payment_received' ? 'paid' : 'requested', paid_amount: key === 'payment_received' ? total / 2 : 0,
        invoice_status: 'none', invoice_path: null, refund_status: null, emailed_at: null,
      }
      const ctx: PaymentContext = {
        companyId,
        booking: { id: 'sample', booking_number: SAMPLE_CODE, status: 'confirmed', pickup_at: `${pickup}T09:00:00Z`, customer_name: guestName, customer_email: 'guest@example.com', guest_access_token: SAMPLE_TOKEN, vehicle_id: (van?.id as string) ?? null },
        settings, terms, total, today: iso(0), pickupDate: pickup, locale, companyName,
        replyTo: null, invoiceEmail: null, vanDeposit: null, payments: [payment],
        // Billed to (2026-12-23): a sample private guest's address, as filled from a booking request.
        billing: { renter_type: 'individual', full_name: guestName, street: 'Hlavná 12', postal_code: '811 01', city: 'Bratislava', country: 'Slovensko' },
      }
      const t = await getTranslations({ locale, namespace: 'paymentEmail' })
      const parts = key === 'payment_received' ? paymentReceivedParts(t, ctx, payment, total / 2)
        : key === 'invoice' ? invoiceParts(t, ctx, payment)
        : paymentRequestParts(t, ctx, payment, origin, { reminder: key === 'payment_reminder' }).parts
      return { ...renderParts(parts), parts }
    }
    case 'contract_copy': {
      const parts = signedContractParts(locale, { name: guestName, booking: SAMPLE_CODE, company: companyName })
      return { ...renderParts(parts), parts }
    }
    case 'checkin_link': {
      const parts = await checkinLinkParts({ locale, guestName, companyName, bookingNumber: SAMPLE_CODE, pickupDate: longDate(pickup), url: checkinUrl(origin, locale, SAMPLE_CODE, SAMPLE_TOKEN) })
      return { ...renderParts(parts), parts }
    }
    case 'pickup_reminder': {
      const t = await getTranslations({ locale, namespace: 'pickupReminderEmail' })
      const time = str(settings.pickup_time).slice(0, 5) || null
      const parts = pickupReminderParts((k, v) => t(k, v), {
        locale, guestName, companyName, vehicleName,
        pickupDate: new Date(`${pickup}T12:00:00Z`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
        pickupTime: time, address: str(c?.address) || null, phone: str(settings.contact_phone) || null,
        tripUrl, checkinUrl: checkinUrl(origin, locale, SAMPLE_CODE, SAMPLE_TOKEN), bookingNumber: SAMPLE_CODE,
      })
      return { ...renderParts(parts), parts }
    }
    case 'voucher_payment':
    case 'voucher_sent': {
      const co = await loadVoucherCompany(supabase, companyId)
      const v: VoucherRow = {
        id: 'sample', company_id: companyId, number: 'V-0001', code: 'GIFT-SAMPLE', amount: 300, currency,
        status: key === 'voucher_sent' ? 'active' : 'pending_payment', buyer_name: guestName, buyer_email: 'guest@example.com', buyer_phone: null,
        recipient_name: null, message: null, delivery: 'email', postal_address: null, vat_mode: 'multi', locale,
        paid_at: null, paid_method: null, issued_at: null, expires_at: iso(365), emailed_at: null, sent_at: null,
        invoice_status: 'none', created_at: new Date().toISOString(), cancelled_at: null, note: null,
      }
      const t = await getTranslations({ locale, namespace: 'voucherEmail' })
      const parts = key === 'voucher_sent' ? voucherParts(t, v, co) : voucherPaymentParts(t, v, co, null).parts
      return { ...renderParts(parts), parts }
    }
    case 'wa_pre_arrival':
    case 'wa_return_prep':
    case 'wa_review_request': {
      const own = str(key === 'wa_pre_arrival' ? settings.pre_arrival_whatsapp_template : key === 'wa_return_prep' ? settings.return_prep_whatsapp_template : settings.review_request_whatsapp_template)
      if (key === 'wa_review_request' && !own) return { subject: null, text: '', own: false, missing: 'review_text' }
      const template = key === 'wa_review_request' ? own : reminderMessage(own, key === 'wa_pre_arrival' ? 'pre_arrival' : 'return_prep', locale)
      const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
      return {
        subject: null, own: !!own,
        text: replaceTemplatePlaceholders(template, {
          customer_name: guestName, vehicle_name: vehicleName, pickup_date: short(pickup), return_date: short(ret),
          guest_link: key === 'wa_review_request'
            ? `${origin}/${locale}/guest/feedback?code=${SAMPLE_CODE}&token=${SAMPLE_TOKEN}`
            : `${origin}/${locale}/guest?code=${SAMPLE_CODE}&token=${SAMPLE_TOKEN}`,
          booking_code: SAMPLE_CODE, company_phone: str(settings.contact_phone), map_link: str(settings.map_link),
        }),
      }
    }
    case 'push_checkin_reminder':
    case 'push_pickup_tomorrow':
    case 'push_return_tomorrow':
    case 'push_staff_reply': {
      const type = `guest_${key.slice('push_'.length)}`
      const m = await buildGuestMessage(type, { vehicle_name: vehicleName, pickup_at: `${iso(1)}T09:00:00Z`, return_at: `${iso(1)}T17:00:00Z`, tz },
        locale, { code: SAMPLE_CODE, token: SAMPLE_TOKEN, companyName }, 'preview')
      return { subject: m.title, text: m.body }
    }
  }
}
