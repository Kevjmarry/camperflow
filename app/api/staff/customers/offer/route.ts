import { NextRequest, NextResponse } from 'next/server'
import { getTranslations } from 'next-intl/server'
import { emailClient } from '@/lib/email/send'
import { createClient } from '@/lib/supabase/server'
import { guestLocale } from '@/lib/guest/checkin'
import {
  OFFER_BODY_MAX, OFFER_MAX_RECIPIENTS, OFFER_SUBJECT_MAX, firstName, isEmail, personalise, unsubscribePath,
  offerHtml, offerImageOk, offerText, type OfferCode,
} from '@/lib/customers/offer'
import { formatMoney } from '@/lib/booking/pricing'

// Offer broadcast (migration 143). Managers email one offer to the clients they picked.
// preview: true → only counts who would get it. Otherwise logs the send (the database caps a
// company at 500 offer emails a day) and emails each client separately, with a one-click
// unsubscribe link. Runs with the manager's own session: RLS + company_id keep it to their company.

export const runtime = 'nodejs'
export const maxDuration = 60

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Body = { customerIds?: unknown; subject?: unknown; message?: unknown; locale?: unknown; preview?: unknown; imageUrl?: unknown; discountId?: unknown }
type Row = { id: string; full_name: string | null; email: string | null; marketing_opt_out_at: string | null; do_not_contact_at: string | null; unsubscribe_token: string; source_type: string | null; marketing_opt_in: boolean | null }

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const [{ data: profile }, { data: canManage }] = await Promise.all([
    supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle(),
    supabase.rpc('current_staff_can_manage'),
  ])
  const companyId = profile?.company_id as string | undefined
  if (!companyId) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  if (canManage !== true) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  const body = (await request.json().catch(() => ({}))) as Body
  const ids = Array.isArray(body.customerIds) ? [...new Set(body.customerIds.filter((v): v is string => typeof v === 'string' && UUID_RE.test(v)))] : []
  if (ids.length === 0) return NextResponse.json({ error: 'no_recipients' }, { status: 400 })
  if (ids.length > OFFER_MAX_RECIPIENTS) return NextResponse.json({ error: 'too_many' }, { status: 400 })
  const preview = body.preview === true
  const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
  const message = typeof body.message === 'string' ? body.message.trim() : ''
  if (!preview && (!subject || subject.length > OFFER_SUBJECT_MAX || !message || message.length > OFFER_BODY_MAX)) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 })
  }
  const locale = guestLocale(body.locale)
  // 217: an image from the company's own offer-images folder, and one of its active discount codes.
  const imageUrl = typeof body.imageUrl === 'string' && body.imageUrl ? body.imageUrl : null
  if (imageUrl && !offerImageOk(imageUrl, process.env.NEXT_PUBLIC_SUPABASE_URL ?? '', companyId)) {
    return NextResponse.json({ error: 'invalid' }, { status: 400 })
  }
  const discountId = typeof body.discountId === 'string' && UUID_RE.test(body.discountId) ? body.discountId : null

  const { data: rows, error } = await supabase
    .from('customers')
    .select('id, full_name, email, marketing_opt_out_at, do_not_contact_at, unsubscribe_token, source_type, marketing_opt_in')
    .eq('company_id', companyId)
    .in('id', ids)
  if (error) return NextResponse.json({ error: 'load_failed' }, { status: 500 })
  const found = (rows ?? []) as Row[]
  // Opted out (143) or flagged "don't contact" by a manager (145): never sent an offer.
  // Imported leads (171) only with an explicit marketing opt-in from the imported file.
  const excluded = (c: Row) => !!c.marketing_opt_out_at || !!c.do_not_contact_at
    || (!!c.source_type && c.marketing_opt_in !== true)
  const optedOut = found.filter(excluded).length
  const recipients = found.filter((c) => !excluded(c) && isEmail(c.email))
  const counts = { recipients: recipients.length, noEmail: found.length - optedOut - recipients.length, optedOut }

  if (preview) return NextResponse.json(counts)
  if (recipients.length === 0) return NextResponse.json({ error: 'no_recipients', ...counts }, { status: 400 })

  let code: OfferCode | null = null
  let untilDate: string | null = null
  if (discountId) {
    const [{ data: d }, { data: cur }] = await Promise.all([
      supabase.from('discounts').select('code, value_type, value, valid_to')
        .eq('company_id', companyId).eq('id', discountId).eq('kind', 'code').eq('active', true).maybeSingle(),
      supabase.from('company_settings').select('booking_currency').eq('id', companyId).maybeSingle(),
    ])
    if (!d?.code) return NextResponse.json({ error: 'invalid' }, { status: 400 })
    const tc = await getTranslations({ locale, namespace: 'offerEmail' })
    const value = d.value_type === 'percent'
      ? tc('codePercent', { value: Number(d.value) })
      : tc('codeAmount', { amount: formatMoney(Number(d.value), cur?.booking_currency ?? 'EUR', locale) })
    untilDate = d.valid_to
      ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d.valid_to}T00:00:00Z`))
      : null
    code = { code: d.code, value, until: untilDate }
  }

  const { error: logError } = await supabase.from('customer_offer_sends').insert({
    company_id: companyId, subject, body: message, recipient_count: recipients.length, image_url: imageUrl,
  })
  if (logError) {
    if (logError.hint === 'daily_limit') return NextResponse.json({ error: 'daily_limit' }, { status: 429 })
    console.error('[offer] log failed', logError)
    return NextResponse.json({ error: 'log_failed' }, { status: 500 })
  }

  const [{ data: settings }, { data: company }] = await Promise.all([
    supabase.from('company_settings').select('name, widget_request_email').eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', companyId).maybeSingle(),
  ])
  const companyName = settings?.name?.trim() || company?.name || ''
  const replyTo = settings?.widget_request_email?.trim() || company?.email || null
  const t = await getTranslations({ locale, namespace: 'offerEmail' })
  const origin = request.nextUrl.origin
  const from = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'
  const resend = emailClient(companyId)

  let sent = 0
  let failed = 0
  for (let i = 0; i < recipients.length; i += 10) {
    const results = await Promise.all(recipients.slice(i, i + 10).map(async (c) => {
      const page = `${origin}${unsubscribePath(locale, c.unsubscribe_token)}`
      const oneClick = `${origin}/api/unsubscribe?t=${encodeURIComponent(c.unsubscribe_token)}`
      const parts = {
        message: personalise(message, firstName(c.full_name)), companyName,
        footer: t('footer', { company: companyName }), unsubscribeLabel: t('unsubscribe'), unsubscribeUrl: page,
        imageUrl, imageAlt: companyName, code, codeLabel: t('codeLabel'),
        untilLabel: untilDate ? t('codeUntil', { date: untilDate }) : null,
      }
      const text = offerText(parts)
      const html = imageUrl || code ? offerHtml(parts) : undefined
      const r = await resend.emails.send({
        from: companyName ? `${companyName.replace(/["<>]/g, '')} <${from.replace(/^.*<|>.*$/g, '')}>` : from,
        to: c.email!.trim(),
        ...(replyTo ? { replyTo } : {}),
        subject: personalise(subject, firstName(c.full_name)),
        text,
        ...(html ? { html } : {}),
        headers: { 'List-Unsubscribe': `<${oneClick}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      }).catch((e: unknown) => ({ error: e }))
      return !r.error
    }))
    for (const ok of results) if (ok) sent++; else failed++
  }
  if (failed) console.error('[offer] some emails failed', { failed, sent })
  return NextResponse.json({ ...counts, sent, failed })
}
