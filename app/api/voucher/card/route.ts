import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { getTranslations } from 'next-intl/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

// Gift vouchers, pay by card (migration 184). The buyer's "Pay by card" link from the payment
// e-mail or the widget: GET ?v=<voucher id>. get_voucher_card_checkout() (anon) answers only for a
// voucher waiting for payment, at most 60 days old, when the company offers card for vouchers on
// an active Stripe account. The Checkout session is created ON the company's own account (money
// goes to the company); the Connect webhook makes the voucher valid. No service key here.
// ?result=paid|cancelled|unavailable shows a small page in the buyer's language.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']
const RESULTS = ['paid', 'cancelled', 'unavailable'] as const
type CheckoutLocale = NonNullable<Stripe.Checkout.SessionCreateParams['locale']>

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!))

async function resultPage(result: (typeof RESULTS)[number], locale: string) {
  const t = await getTranslations({ locale, namespace: 'voucherCard' })
  const html = `<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(t(`${result}.title`))}</title></head>
<body style="font-family:system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 16px;color:#111">
<h1 style="font-size:22px" data-testid="voucher-card-result" data-result="${result}">${esc(t(`${result}.title`))}</h1>
<p style="font-size:16px;line-height:1.5">${esc(t(`${result}.text`))}</p></body></html>`
  return new NextResponse(html, {
    status: result === 'unavailable' ? 404 : 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  })
}

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const lParam = q.get('l') ?? ''
  const result = q.get('result') ?? ''
  if ((RESULTS as readonly string[]).includes(result)) {
    return resultPage(result as (typeof RESULTS)[number], LOCALES.includes(lParam) ? lParam : 'en')
  }
  const voucherId = q.get('v') ?? ''
  const fallback = LOCALES.includes(lParam) ? lParam : 'en'
  if (!UUID_RE.test(voucherId)) return resultPage('unavailable', fallback)

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await supabase.rpc('get_voucher_card_checkout', { p_voucher_id: voucherId })
  const c = data as { account: string; voucher_id: string; company_id: string; number: string; amount: number; currency: string; locale: string; company: string; email: string | null } | null
  const key = process.env.STRIPE_SECRET_KEY
  if (error || !c || !(Number(c.amount) > 0) || !key) return resultPage('unavailable', fallback)

  const locale = LOCALES.includes(c.locale) ? c.locale : 'en'
  const origin = (process.env.NEXT_PUBLIC_APP_URL || request.nextUrl.origin).replace(/\/+$/, '')
  const back = (r: string) => `${origin}/api/voucher/card?result=${r}&l=${locale}`
  try {
    const t = await getTranslations({ locale, namespace: 'voucherCard' })
    const stripe = new Stripe(key)
    const metadata = { camperflow_voucher_id: c.voucher_id, camperflow_company_id: c.company_id, voucher_number: c.number }
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        quantity: 1,
        price_data: {
          currency: c.currency.toLowerCase(),
          unit_amount: Math.round(Number(c.amount) * 100),
          product_data: { name: `${c.company} · ${t('product')} ${c.number}` },
        },
      }],
      ...(c.email ? { customer_email: c.email } : {}),
      locale: locale as CheckoutLocale,
      metadata,
      payment_intent_data: { metadata, description: `${t('product')} ${c.number}` },
      client_reference_id: c.voucher_id,
      success_url: back('paid'),
      cancel_url: back('cancelled'),
    }, { stripeAccount: c.account })
    if (!session.url) throw new Error('no session url')
    return NextResponse.redirect(session.url, 303)
  } catch (e) {
    console.error('[voucher/card] failed', e instanceof Error ? e.message : e)
    return resultPage('unavailable', locale)
  }
}
