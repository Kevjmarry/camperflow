import Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import type { BillingStatus } from './catalog'
import { isSupportSession } from '@/lib/staff/supportGuard'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// Shared by the in-app billing routes (checkout, change): the signed-in admin / manager's own
// company, read under RLS with the user's session (no service key), plus a Stripe client.

export type BillingCompany = {
  companyId: string
  email: string | null
  status: BillingStatus
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
}

export async function billingCompany(): Promise<{ ok: true; company: BillingCompany; stripe: Stripe } | { ok: false; status: number; error: string }> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { ok: false, status: 401, error: 'unauthorized' }
  const { data: profile } = await supabase.from('staff_profiles')
    .select('company_id, role, can_manage, can_setup').eq('auth_user_id', user.id).maybeSingle()
  if (!profile?.company_id) return { ok: false, status: 403, error: 'no_profile' }
  if (!profileCanSetup(profile) /* 254: set-up rights */) return { ok: false, status: 403, error: 'managers_only' }
  if (await isSupportSession(supabase, user.id)) return { ok: false, status: 403, error: 'support_not_allowed' }

  const [{ data: status, error: statusError }, { data: company }] = await Promise.all([
    supabase.rpc('my_billing_status'),
    supabase.from('companies').select('stripe_customer_id, stripe_subscription_id').eq('id', profile.company_id).maybeSingle(),
  ])
  if (statusError || !status || !company) return { ok: false, status: 404, error: 'no_company' }
  const st = status as BillingStatus
  // The demo companies never pay (CI and demos run on them).
  if (st.exempt) return { ok: false, status: 409, error: 'exempt' }

  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return { ok: false, status: 503, error: 'not_configured' }
  return {
    ok: true,
    stripe: new Stripe(key),
    company: {
      companyId: profile.company_id as string,
      email: user.email ?? null,
      status: st,
      stripeCustomerId: (company.stripe_customer_id as string | null) ?? null,
      stripeSubscriptionId: (company.stripe_subscription_id as string | null) ?? null,
    },
  }
}

/** Stripe price ids for lookup keys, in the same order; null when any is missing or inactive. */
export async function pricesFor(stripe: Stripe, keys: string[]): Promise<string[] | null> {
  const { data } = await stripe.prices.list({ lookup_keys: keys, active: true, limit: 100 })
  const ids = keys.map((k) => data.find((p) => p.lookup_key === k)?.id ?? null)
  return ids.every(Boolean) ? (ids as string[]) : null
}

export const siteUrl = () =>
  process.env.NODE_ENV === 'development' ? 'http://localhost:3000' : (process.env.NEXT_PUBLIC_SITE_URL || 'https://app.camperflow.io')
