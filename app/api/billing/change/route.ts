import { NextRequest, NextResponse } from 'next/server'
import type Stripe from 'stripe'
import { billingCompany, pricesFor } from '@/lib/billing/routeCompany'
import { isPaying, lookupKeysFor, parseChoice, planItemChanges } from '@/lib/billing/stripePrices'

// A paying company changes its plan or add-ons from "Your plan". Stripe prorates the rest of
// the billing period and invoices it straight away (Kevin, 2026-12-22: upgrades are charged now,
// not at a yearly renewal; a downgrade leaves a credit for later invoices). The webhook
// (customer.subscription.updated) then sets the plan, limits and add-ons.
// payment_behavior pending_if_incomplete: when the proration invoice cannot be paid, Stripe keeps
// the old plan (a "pending update", dropped after about 23 hours unless that invoice is paid), so
// nobody gets a bigger plan without paying for it. Pending updates cannot remove a line, so lines
// get new prices (planItemChanges) and a line no longer needed (an add-on dropped) is removed in a
// second call, only after the first one went through.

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

    const plan = planItemChanges(sub.items.data.map((it) => ({ id: it.id, price: it.price.id, lookupKey: it.price.lookup_key ?? null })), wanted)
    if (plan.swaps.length + plan.adds.length + plan.removes.length === 0) return NextResponse.json({ ok: true, changed: false })

    if (sub.metadata?.company_id !== company.companyId) {
      await stripe.subscriptions.update(sub.id, { metadata: { ...sub.metadata, company_id: company.companyId } })
    }
    const items: Stripe.SubscriptionUpdateParams.Item[] = [
      ...plan.swaps.map((s) => ({ id: s.id, price: s.price, quantity: 1 })),
      ...plan.adds.map((price) => ({ price, quantity: 1 })),
    ]
    if (items.length > 0) {
      const updated = await stripe.subscriptions.update(sub.id, {
        items,
        proration_behavior: 'always_invoice',
        payment_behavior: 'pending_if_incomplete',
        expand: ['latest_invoice'],
      })
      if (updated.pending_update) {
        // Not paid: the plan stays as it was (nothing removed either). The invoice page lets them
        // pay (card check, other card); Stripe voids it and drops the change after ~23 hours.
        const invoice = updated.latest_invoice && typeof updated.latest_invoice === 'object' ? updated.latest_invoice : null
        return NextResponse.json({ error: 'payment_failed', invoice_url: invoice?.hosted_invoice_url ?? null }, { status: 402 })
      }
    }
    if (plan.removes.length > 0) {
      // Only lowers the price (a credit for the rest of the period), so no payment can fail here.
      await stripe.subscriptions.update(sub.id, {
        items: plan.removes.map((id) => ({ id, deleted: true })),
        proration_behavior: 'always_invoice',
      })
    }
    return NextResponse.json({ ok: true, changed: true })
  } catch (error) {
    // A declined card can also come back as an error; the plan is unchanged then too.
    if ((error as { type?: string })?.type === 'StripeCardError') return NextResponse.json({ error: 'payment_failed', invoice_url: null }, { status: 402 })
    console.error('[billing/change] error:', error)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
