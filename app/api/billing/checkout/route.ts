import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { billingCompany, pricesFor, siteUrl } from '@/lib/billing/routeCompany'
import { isPaying, keepTrialUntil, lookupKeysFor, parseChoice } from '@/lib/billing/stripePrices'

// First subscription from "Your plan": a Stripe Checkout page for the chosen plan and add-ons.
// Trial days left are kept (the card is charged when the trial would have ended). The company
// is linked to the Stripe customer by the webhook (checkout.session.completed, metadata.company_id).

const LOCALES = ['en', 'de', 'sk', 'cs', 'pl']

export async function POST(request: NextRequest) {
  try {
    const auth = await billingCompany()
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { company, stripe } = auth

    const body = await request.json().catch(() => null)
    const choice = parseChoice(body)
    if (!choice) return NextResponse.json({ error: 'bad_plan' }, { status: 400 })
    const locale = LOCALES.includes((body as { locale?: string })?.locale ?? '') ? (body as { locale: string }).locale : 'en'

    // Already paying: plan changes go through /api/billing/change.
    if (company.stripeSubscriptionId && isPaying(company.status.subscription_status)) {
      return NextResponse.json({ error: 'already_subscribed' }, { status: 409 })
    }

    const prices = await pricesFor(stripe, lookupKeysFor(choice.plan, choice.addons, choice.interval))
    if (!prices) return NextResponse.json({ error: choice.interval === 'year' ? 'prices_missing_yearly' : 'prices_missing' }, { status: 503 })

    const trialEnd = keepTrialUntil(company.status.trial_ends_at)
    const automaticTax = process.env.STRIPE_AUTOMATIC_TAX === '1'
    const back = `${siteUrl()}/${locale}/staff/settings/billing`
    const meta = { company_id: company.companyId }

    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'subscription',
      line_items: prices.map((price) => ({ price, quantity: 1 })),
      client_reference_id: company.companyId,
      metadata: meta,
      subscription_data: { metadata: meta, ...(trialEnd ? { trial_end: trialEnd } : {}) },
      tax_id_collection: { enabled: true },
      automatic_tax: { enabled: automaticTax },
      billing_address_collection: automaticTax ? 'required' : 'auto',
      locale: locale as NonNullable<Stripe.Checkout.SessionCreateParams['locale']>,
      success_url: `${back}?checkout=success`,
      cancel_url: `${back}?checkout=cancelled`,
      ...(company.stripeCustomerId
        ? { customer: company.stripeCustomerId, customer_update: { name: 'auto', address: 'auto' } }
        : { customer_email: company.email ?? undefined }),
    }
    const session = await stripe.checkout.sessions.create(params)
    return NextResponse.json({ url: session.url })
  } catch (error) {
    console.error('[billing/checkout] error:', error)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
