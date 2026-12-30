import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createServiceClient } from '@/lib/supabase/server'
import { PLAN_CATALOG, PAID_ADDONS } from '@/lib/billing/catalog'
import { accessFromItems, isPaying, shouldApplySubscription } from '@/lib/billing/stripePrices'
import { periodEndOf } from '@/lib/billing/renewal'
import { companyStatusFromStripe, lifecycleUpdate, PAST_DUE_FROM } from '@/lib/accounts/lifecycle'

type Service = ReturnType<typeof createServiceClient>

/** Stripe status of a subscription; null when Stripe no longer has it. */
async function stripeStatusOf(stripe: Stripe, id: string): Promise<string | null> {
  try { return (await stripe.subscriptions.retrieve(id)).status }
  catch (e) { if ((e as { code?: string })?.code === 'resource_missing') return null; throw e }
}

/**
 * A subscription's state → the company: status, plan and limits, and the paid add-ons
 * (on while paying and in the subscription; off when removed, cancelled or paused — a running
 * trial is left alone). Free add-ons and billing-exempt (demo) companies are never touched.
 * The subscription is read fresh from Stripe (events can arrive late and out of order), and only
 * the company's own live subscription may change it: an old or second subscription is ignored.
 */
async function syncSubscription(supabase: Service, stripe: Stripe, subId: string): Promise<string | null> {
  const sub = await stripe.subscriptions.retrieve(subId)
  const customerId = typeof sub.customer === 'string' ? sub.customer : sub.customer.id
  const { data: company } = await supabase.from('companies')
    .select('id, billing_exempt, cancelled_at, stripe_subscription_id').eq('stripe_customer_id', customerId).maybeSingle()
  if (!company) return null // e.g. a website checkout before its company exists (stripe-signup links it)

  const storedId = (company.stripe_subscription_id as string | null) ?? null
  if (storedId && storedId !== sub.id && !shouldApplySubscription(storedId, await stripeStatusOf(stripe, storedId), sub.id)) {
    console.warn('[webhooks/stripe] ignored subscription %s (%s) for company %s: its live subscription is %s', sub.id, sub.status, company.id, storedId)
    return null
  }

  // Stripe's words (canceled, unpaid, incomplete, paused …) → what the database accepts (165).
  const status = companyStatusFromStripe(sub.status, !!sub.pause_collection)
  const access = accessFromItems(sub.items.data.map((it) => ({ lookupKey: it.price?.lookup_key ?? null, priceId: it.price?.id ?? null })))
  if (access.unknown.length) console.warn('[webhooks/stripe] unknown prices %s for customer %s', access.unknown.join(','), customerId)

  const update: Record<string, unknown> = {
    subscription_status: status, stripe_subscription_id: sub.id,
    ...lifecycleUpdate(status, { cancelled_at: (company.cancelled_at as string | null) ?? null }, new Date()),
  }
  if (access.plan) {
    const p = PLAN_CATALOG[access.plan]
    update.subscription_plan = access.plan
    update.included_vehicles = p.vehicles
    update.included_staff = p.staff
    update.max_extra_vehicles = 0
    update.max_extra_staff = 0
    const [vehiclesRes, staffRes] = await Promise.all([
      supabase.from('vehicles').select('id', { count: 'exact', head: true }).eq('company_id', company.id).eq('lifecycle_status', 'active'),
      supabase.from('staff_profiles').select('id', { count: 'exact', head: true }).eq('company_id', company.id).eq('active', true).eq('is_support', false),
    ])
    update.over_limit = (vehiclesRes.count ?? 0) > p.vehicles || (staffRes.count ?? 0) > p.staff
    // Migration 210: monthly or yearly, and when it renews (for the app's yearly reminder).
    update.billing_interval = access.interval
    update.current_period_end = periodEndOf(sub as unknown as Parameters<typeof periodEndOf>[0])
  }
  const { error } = await supabase.from('companies').update(update).eq('id', company.id)
  if (error) return error.message

  if (company.billing_exempt) return null
  const paying = isPaying(status)
  const { data: rows } = await supabase.from('company_addons')
    .select('addon_key, enabled, trial_ends_at').eq('company_id', company.id).in('addon_key', PAID_ADDONS as unknown as string[])
  const now = Date.now()
  for (const key of PAID_ADDONS) {
    const row = (rows ?? []).find((r) => r.addon_key === key) as { enabled: boolean; trial_ends_at: string | null } | undefined
    if (paying && access.addons[key]) {
      const { error: e } = await supabase.from('company_addons').upsert(
        { company_id: company.id, addon_key: key, enabled: true, included_in_plan: true, trial_ends_at: null, activated_at: new Date().toISOString() },
        { onConflict: 'company_id,addon_key' })
      if (e) return e.message
    } else if (row?.enabled && !(row.trial_ends_at && Date.parse(row.trial_ends_at) > now)) {
      const { error: e } = await supabase.from('company_addons')
        .update({ enabled: false, included_in_plan: false }).eq('company_id', company.id).eq('addon_key', key)
      if (e) return e.message
    }
  }
  return null
}

export async function POST(request: NextRequest) {
  const stripeKey = process.env.STRIPE_SECRET_KEY
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET

  if (!stripeKey || !webhookSecret) {
    return NextResponse.json({ error: 'Stripe not configured' }, { status: 500 })
  }

  const body = await request.text()
  const signature = request.headers.get('stripe-signature')
  if (!signature) {
    return NextResponse.json({ error: 'Missing stripe-signature header' }, { status: 400 })
  }

  const stripe = new Stripe(stripeKey)
  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, signature, webhookSecret)
  } catch (err) {
    console.error('[webhooks/stripe] signature verification failed:', err)
    return NextResponse.json({ error: 'Invalid signature' }, { status: 400 })
  }

  const supabase = createServiceClient()

  if (event.type === 'checkout.session.completed') {
    // In-app checkout (PR B): link the company named in the session to its Stripe customer,
    // then apply the subscription (its own events may arrive before this link exists).
    const session = event.data.object as Stripe.Checkout.Session
    const companyId = session.metadata?.company_id
    const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id
    const subId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id
    if (session.mode === 'subscription' && companyId && customerId && subId) {
      const { data: company } = await supabase.from('companies')
        .select('id, billing_exempt, stripe_customer_id').eq('id', companyId).maybeSingle()
      if (company && !company.billing_exempt && (!company.stripe_customer_id || company.stripe_customer_id === customerId)) {
        // The customer only; syncSubscription stores the subscription unless the company already
        // has another live one (e.g. a second checkout from another tab).
        if (!company.stripe_customer_id) {
          const { error } = await supabase.from('companies').update({ stripe_customer_id: customerId }).eq('id', company.id)
          if (error) {
            console.error('[webhooks/stripe] link failed company=%s error=%s', companyId, error.message)
            return NextResponse.json({ error: 'DB update failed' }, { status: 500 })
          }
        }
        const failed = await syncSubscription(supabase, stripe, subId)
        if (failed) {
          console.error('[webhooks/stripe] sync failed event=%s company=%s error=%s', event.type, companyId, failed)
          return NextResponse.json({ error: 'DB update failed' }, { status: 500 })
        }
      } else if (company) {
        console.warn('[webhooks/stripe] checkout for company %s not linked (exempt or other customer)', companyId)
      }
    }
  } else if (
    event.type === 'customer.subscription.created' ||
    event.type === 'customer.subscription.updated' ||
    event.type === 'customer.subscription.deleted'
  ) {
    const sub = event.data.object as Stripe.Subscription
    const failed = await syncSubscription(supabase, stripe, sub.id)
    if (failed) {
      console.error('[webhooks/stripe] update failed event=%s subscription=%s error=%s', event.type, sub.id, failed)
      return NextResponse.json({ error: 'DB update failed' }, { status: 500 })
    }
  } else if (event.type === 'invoice.payment_failed') {
    const invoice = event.data.object as Stripe.Invoice
    const raw = invoice.customer
    const customerId =
      typeof raw === 'string' ? raw :
      raw && typeof raw === 'object' && 'id' in raw ? (raw as { id: string }).id :
      null

    if (customerId) {
      const { error } = await supabase
        .from('companies')
        .update({ subscription_status: 'past_due' })
        .eq('stripe_customer_id', customerId)
        // Only a running subscription: a late failure for a cancelled one must not restore access.
        .in('subscription_status', [...PAST_DUE_FROM])

      if (error) {
        console.error('[webhooks/stripe] update failed event=invoice.payment_failed customer=%s error=%s', customerId, error.message)
        return NextResponse.json({ error: 'DB update failed' }, { status: 500 })
      }
    }
  }

  return NextResponse.json({ received: true })
}
