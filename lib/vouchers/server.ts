import type { SupabaseClient } from '@supabase/supabase-js'
import QRCode from 'qrcode'
import { getTranslations } from 'next-intl/server'
import { blockToken, renderParts, type EmailParts, type OwnTemplate } from '@/lib/guestMessages/templates'
import { emailClient } from '@/lib/email/send'
import { formatMoney } from '@/lib/booking/pricing'
import { formatIban, paymentQrPayload } from '@/lib/payments/qr'
import { renderVoucherPdf } from './pdf'

// Gift vouchers V1 (migration 181): what the staff voucher routes share. Runs with the staff
// member's session: reads under RLS (own company); changes go through create_voucher /
// update_voucher, which check the caller's company and role. A failed e-mail never undoes a change.

export interface VoucherRow {
  id: string; company_id: string; number: string; code: string; amount: number; currency: string
  status: 'pending_payment' | 'active' | 'cancelled'
  buyer_name: string; buyer_email: string | null; buyer_phone: string | null
  recipient_name: string | null; message: string | null; delivery: 'email' | 'post'; postal_address: string | null
  vat_mode: 'single' | 'multi'; locale: string; paid_at: string | null; paid_method: string | null
  issued_at: string | null; expires_at: string | null; emailed_at: string | null; sent_at: string | null
  invoice_status: 'none' | 'to_send' | 'sent'; created_at: string; cancelled_at: string | null; note: string | null
}

export const toVoucher = (r: Record<string, unknown>): VoucherRow => ({ ...(r as unknown as VoucherRow), amount: Number(r.amount ?? 0) })

export interface VoucherCompany {
  name: string; logoUrl: string | null; accent: string | null; replyTo: string | null; invoiceEmail: string | null
  iban: string; bic: string; accountName: string; terms: string | null; contact: string | null
  /** 224: the terms per language. */
  termsI18n: Record<string, string> | null
}

export async function loadVoucherCompany(supabase: SupabaseClient, companyId: string): Promise<VoucherCompany> {
  const [{ data: s }, { data: c }] = await Promise.all([
    supabase.from('company_settings')
      .select('name, logo_url, primary_color, widget_request_email, payment_invoice_email, payment_iban, payment_bic, payment_account_name, voucher_terms, voucher_terms_i18n')
      .eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', companyId).maybeSingle(),
  ])
  const r = (s ?? {}) as Record<string, unknown>
  const str = (v: unknown) => String(v ?? '').trim()
  const name = str(r.name) || str(c?.name)
  const replyTo = str(r.widget_request_email) || str(c?.email) || null
  return {
    name, logoUrl: str(r.logo_url) || null, accent: str(r.primary_color) || null, replyTo,
    invoiceEmail: str(r.payment_invoice_email) || replyTo,
    iban: str(r.payment_iban), bic: str(r.payment_bic), accountName: str(r.payment_account_name) || name,
    terms: str(r.voucher_terms) || null, contact: replyTo,
    termsI18n: r.voucher_terms_i18n && typeof r.voucher_terms_i18n === 'object' ? r.voucher_terms_i18n as Record<string, string> : null,
  }
}

const formatDate = (d: string, locale: string) =>
  new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`))

const send = async (payload: Parameters<ReturnType<typeof emailClient>['emails']['send']>[0], companyId?: string) => {
  try {
    const r = await emailClient(companyId).emails.send(payload)
    if (r.error) { console.error('[vouchers] email failed', r.error); return false }
    return true
  } catch (e) { console.error('[vouchers] email failed', e); return false }
}

/** The voucher PDF in the voucher's language. Only for an active voucher (it has an expiry date). */
export async function voucherPdf(v: VoucherRow, co: VoucherCompany): Promise<Uint8Array> {
  const t = await getTranslations({ locale: v.locale, namespace: 'voucherPdf' })
  return renderVoucherPdf({
    companyName: co.name, logoUrl: co.logoUrl, accent: co.accent,
    labels: { title: t('title'), for: t('for'), from: t('from'), code: t('code'), validUntil: t('validUntil'), number: t('number'), howTo: t('howTo'), terms: t('terms') },
    amount: formatMoney(v.amount, v.currency, v.locale), code: v.code, number: v.number,
    recipient: v.recipient_name, buyer: v.buyer_name, message: v.message,
    validUntil: v.expires_at ? formatDate(v.expires_at, v.locale) : '—',
    howTo: t('howToText', { company: co.name }), terms: (typeof co.termsI18n?.[v.locale] === 'string' ? co.termsI18n[v.locale].trim() : '') || co.terms, contact: co.contact,
  })
}

/** To the buyer: how to pay for the voucher (bank details + QR code), sent when it is created. */
/** The buyer's "Pay by card" link (184): opens Stripe Checkout on the company's own account. */
export const voucherCardUrl = (origin: string, voucherId: string) => `${origin.replace(/\/+$/, '')}/api/voucher/card?v=${voucherId}`

/** Card link for a voucher, or null when the company doesn't offer card for vouchers (184). */
export async function voucherCardLink(supabase: SupabaseClient, voucherId: string, origin: string): Promise<string | null> {
  const { data } = await supabase.rpc('get_voucher_card_checkout', { p_voucher_id: voucherId })
  return data ? voucherCardUrl(origin, voucherId) : null
}

type Tr = (key: string, values?: Record<string, string | number>) => string

/** Guest messages page (2026-12-21): the voucher payment e-mail without sending; emailVoucherPayment sends this. */
/** The voucher payment e-mail as a template (whole-e-mail editor, 211): amount, bank details,
 *  card link and delivery note are locked. */
export function voucherPaymentParts(t: Tr, v: VoucherRow, co: VoucherCompany, cardUrl: string | null = null): { parts: EmailParts; qr: string | null } {
  const money = formatMoney(v.amount, v.currency, v.locale)
  const hasBank = !!co.iban
  const qr = hasBank ? paymentQrPayload({ iban: co.iban, bic: co.bic, name: co.accountName, amount: v.amount, currency: v.currency, reference: v.number }) : null
  const join = (xs: (string | null)[]) => xs.filter((l): l is string => l !== null).join('\n')
  return {
    qr,
    parts: {
      key: 'voucher_payment', locale: v.locale,
      subject: t('paySubject', { company: '{company_name}', number: '{voucher_number}' }),
      body: [t('greeting', { name: '{customer_name}' }), blockToken('voucher_pay'), blockToken('bank'), blockToken('card'), blockToken('delivery'), '{company_name}'].join('\n\n'),
      values: voucherValues(v, co),
      blocks: {
        voucher_pay: t('payIntro', { company: co.name, amount: money, number: v.number }),
        bank: hasBank ? join([t('bankTitle'), `${t('accountName')}: ${co.accountName}`, `IBAN: ${formatIban(co.iban)}`, co.bic ? `BIC: ${co.bic}` : null,
          `${t('amount')}: ${money}`, `${t('reference')}: ${v.number}`, qr ? t('qr') : null]) : t('payContact'),
        card: cardUrl ? `${t('payCard')}\n${cardUrl}` : null,
        delivery: v.delivery === 'email' ? t('afterPaidEmail') : t('afterPaidPost'),
      },
    },
  }
}

export function voucherPaymentMail(t: Tr, v: VoucherRow, co: VoucherCompany, cardUrl: string | null = null, own?: OwnTemplate): { subject: string; text: string; qr: string | null } {
  const { parts, qr } = voucherPaymentParts(t, v, co, cardUrl)
  return { ...renderParts(parts, own), qr }
}

/** The voucher e-mail as a template (211): the amount, expiry and code are locked. */
export function voucherParts(t: Tr, v: VoucherRow, co: VoucherCompany): EmailParts {
  return {
    key: 'voucher_sent', locale: v.locale,
    subject: t('voucherSubject', { company: '{company_name}' }),
    body: [t('greeting', { name: '{customer_name}' }), blockToken('voucher'), '{company_name}'].join('\n\n'),
    values: voucherValues(v, co),
    blocks: {
      voucher: `${t('voucherIntro', { amount: formatMoney(v.amount, v.currency, v.locale), date: v.expires_at ? formatDate(v.expires_at, v.locale) : '—' })}\n${t('voucherCode', { code: v.code })}`,
    },
  }
}

/** The voucher e-mail's text (the PDF is attached by emailVoucher). */
export function voucherMail(t: Tr, v: VoucherRow, co: VoucherCompany, own?: OwnTemplate): { subject: string; text: string } {
  return renderParts(voucherParts(t, v, co), own)
}

/** Placeholders for the company's own text (Guest messages, 203 / 211). */
const voucherValues = (v: VoucherRow, co: VoucherCompany) => ({ customer_name: v.buyer_name, company_name: co.name, voucher_number: v.number })
/** The company's text: the whole e-mail (211) or, from older callers, its own paragraph (203). */
const asOwn = (own: OwnTemplate | string | null): OwnTemplate => (typeof own === 'string' ? { text: own } : own ?? {})

/** `own`: the company's own text in the buyer's language (Guest messages, 203). */
export async function emailVoucherPayment(v: VoucherRow, co: VoucherCompany, cardUrl: string | null = null, own: OwnTemplate | string | null = null): Promise<boolean> {
  if (!v.buyer_email) return false
  const t = await getTranslations({ locale: v.locale, namespace: 'voucherEmail' })
  const { subject, text, qr } = voucherPaymentMail(t, v, co, cardUrl, asOwn(own))
  const attachments = qr ? [{ filename: `voucher-${v.number}.png`, content: await QRCode.toBuffer(qr, { margin: 2, width: 360 }) }] : undefined
  return send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: v.buyer_email,
    ...(co.replyTo ? { replyTo: co.replyTo } : {}),
    subject,
    text,
    ...(attachments ? { attachments } : {}),
  }, v.company_id)
}

/** To the buyer: the voucher PDF (after it is paid, for e-mail delivery, or on "send again"). */
export async function emailVoucher(v: VoucherRow, co: VoucherCompany, own: OwnTemplate | string | null = null): Promise<boolean> {
  if (!v.buyer_email || v.status !== 'active') return false
  const t = await getTranslations({ locale: v.locale, namespace: 'voucherEmail' })
  const pdf = await voucherPdf(v, co)
  return send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: v.buyer_email,
    ...(co.replyTo ? { replyTo: co.replyTo } : {}),
    ...voucherMail(t, v, co, asOwn(own)),
    attachments: [{ filename: `voucher-${v.number}.pdf`, content: Buffer.from(pdf) }],
  }, v.company_id)
}

/** Single-purpose vouchers: tell the company to issue the tax invoice for the sale (English, like other company e-mails). */
export async function emailVoucherInvoiceTask(v: VoucherRow, co: VoucherCompany, origin: string): Promise<boolean> {
  if (v.invoice_status !== 'to_send' || !co.invoiceEmail) return false
  const en = formatMoney(v.amount, v.currency, 'en')
  return send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io', to: co.invoiceEmail,
    subject: `Voucher paid – please issue the tax invoice (${v.number})`,
    text: [
      `Gift voucher ${v.number} (${en}) was marked as paid by ${v.buyer_name}${v.buyer_email ? ` (${v.buyer_email})` : ''}.`,
      '',
      'Your vouchers are set as single-purpose, so VAT is due on the sale: please issue the tax invoice',
      'in your accounting software, then mark it sent on Pricing → Vouchers in CamperFlow.',
      '',
      `Open vouchers: ${origin}/en/staff/pricing#vouchers`,
    ].join('\n'),
  })
}
