import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { appOrigin } from '@/lib/server/appOrigin'

// Guest payments part 3 (migration 162): the guest's "Pay by card" button (a plain form post from
// the guest booking page). Only with the booking's secret token: get_guest_card_checkout() returns
// the payment only when the company offers card payment on an active connected Stripe account.
// The Checkout session is created ON the company's own account (money goes to the company);
// the Connect webhook marks the payment received. No service key here.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']
type CheckoutLocale = NonNullable<Stripe.Checkout.SessionCreateParams['locale']>

export async function POST(request: NextRequest) {
  const form = await request.formData().catch(() => null)
  const code = String(form?.get('code') ?? '').trim().slice(0, 60)
  const token = String(form?.get('token') ?? '').trim()
  const paymentId = String(form?.get('payment') ?? '').trim()
  const locale = LOCALES.includes(String(form?.get('locale'))) ? String(form?.get('locale')) : 'en'
  const origin = appOrigin(request.nextUrl)
  const back = (q: string) => `${origin}/${locale}/guest/bookings/${encodeURIComponent(code)}?token=${encodeURIComponent(token)}${q}`
  if (!code || !UUID_RE.test(token) || !UUID_RE.test(paymentId)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data, error } = await supabase.rpc('get_guest_card_checkout', { p_code: code, p_token: token, p_payment_id: paymentId })
  const c = data as { account: string; payment_id: string; number: string; amount: number; currency: string; booking_number: string; company: string; email: string | null } | null
  if (error || !c || !(Number(c.amount) > 0)) return NextResponse.redirect(back('&card=unavailable'), 303)

  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return NextResponse.redirect(back('&card=unavailable'), 303)
  try {
    const stripe = new Stripe(key)
    const metadata = { camperflow_payment_id: c.payment_id, booking_number: c.booking_number, pro_forma: c.number }
    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        quantity: 1,
        price_data: {
          currency: c.currency.toLowerCase(),
          unit_amount: Math.round(Number(c.amount) * 100),
          product_data: { name: `${c.company} · ${c.booking_number} · ${c.number}` },
        },
      }],
      ...(c.email ? { customer_email: c.email } : {}),
      locale: (locale === 'cs' ? 'cs' : locale) as CheckoutLocale,
      metadata,
      payment_intent_data: { metadata, description: `${c.booking_number} ${c.number}` },
      client_reference_id: c.payment_id,
      success_url: back('&card=paid'),
      cancel_url: back('&card=cancelled'),
    }, {
      stripeAccount: c.account,
      // Audit 2026-12-27: a second click or a second tab within 24 h gets the same Checkout page,
      // so one request can't be paid twice by card (a changed amount or language makes a new one).
      idempotencyKey: `cf-card:${c.payment_id}:${Math.round(Number(c.amount) * 100)}:${locale}`,
    })
    if (!session.url) throw new Error('no session url')
    return NextResponse.redirect(session.url, 303)
  } catch (e) {
    console.error('[guest/payments/card] failed', e instanceof Error ? e.message : e)
    return NextResponse.redirect(back('&card=unavailable'), 303)
  }
}
