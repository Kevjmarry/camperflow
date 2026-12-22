import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { billingCompany, pricesFor } from '@/lib/billing/routeCompany'
import { isPaying, lookupKeysFor, parseChoice } from '@/lib/billing/stripePrices'

// A paying company changes its plan or add-ons from "Your plan". Stripe prorates the rest of
// the billing period and invoices it straight away (Kevin, 2026-12-22: upgrades are charged now,
// not at a yearly renewal; a downgrade leaves a credit for later invoices). The webhook
// (customer.subscription.updated) then sets the plan, limits and add-ons.

export async function POST(request: NextRequest) {
  try {
    const auth = await billingCompany()
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status })
    const { company, stripe } = auth

    const choice = parseChoice(await request.json().catch(() => null))
    if (!choice) return NextResponse.json({ error: 'bad_plan' }, { status: 400 })
    if (!company.stripeSubscriptionId || !company.stripeCustomerId || !isPaying(company.status.subscription_status)) {
      return NextResponse.json({ error: 'no_subscription' }, { status: 409 })
    }

    const sub = await stripe.subscriptions.retrieve(company.stripeSubscriptionId)
    const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer.id
    // Only this company's own subscription.
    if (customer !== company.stripeCustomerId) return NextResponse.json({ error: 'no_subscription' }, { status: 409 })

    const wanted = await pricesFor(stripe, lookupKeysFor(choice.plan, choice.addons, choice.interval))
    if (!wanted) return NextResponse.json({ error: choice.interval === 'year' ? 'prices_missing_yearly' : 'prices_missing' }, { status: 503 })

    const have = sub.items.data.map((it) => ({ id: it.id, price: it.price.id }))
    const items: Stripe.SubscriptionUpdateParams.Item[] = [
      ...have.filter((h) => !wanted.includes(h.price)).map((h) => ({ id: h.id, deleted: true })),
      ...wanted.filter((p) => !have.some((h) => h.price === p)).map((price) => ({ price, quantity: 1 })),
    ]
    if (items.length === 0) return NextResponse.json({ ok: true, changed: false })

    await stripe.subscriptions.update(sub.id, {
      items,
      proration_behavior: 'always_invoice',
      metadata: { ...sub.metadata, company_id: company.companyId },
    })
    return NextResponse.json({ ok: true, changed: true })
  } catch (error) {
    console.error('[billing/change] error:', error)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
