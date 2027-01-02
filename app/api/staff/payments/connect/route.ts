import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { isSupportSession } from '@/lib/staff/supportGuard'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// Guest payments part 3 (migration 162): connect the company's OWN Stripe account (Standard type:
// the company has its own Stripe dashboard and pays its own Stripe fees; card money goes straight
// to it). Runs with the signed-in admin / manager's session; set_company_connect() checks the
// role and writes only the caller's company. No service key.
//   POST → create the account (once) and return Stripe's onboarding link
//   GET  → after onboarding: ask Stripe whether the account can take payments, store the status

async function staffCompany() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return { error: 'unauthorized', status: 401 } as const
  const { data: profile } = await supabase.from('staff_profiles')
    .select('company_id, role, can_manage, can_setup').eq('auth_user_id', user.id).maybeSingle()
  if (!profile?.company_id) return { error: 'no_profile', status: 403 } as const
  if (!profileCanSetup(profile) /* 254: set-up rights */) return { error: 'managers_only', status: 403 } as const
  if (await isSupportSession(supabase, user.id)) return { error: 'support_not_allowed', status: 403 } as const
  const key = process.env.STRIPE_SECRET_KEY
  if (!key) return { error: 'not_configured', status: 503 } as const
  const { data: company } = await supabase.from('companies')
    .select('id, name, email, stripe_connect_account_id, stripe_connect_status').eq('id', profile.company_id).maybeSingle()
  if (!company) return { error: 'no_company', status: 404 } as const
  return { supabase, user, company, stripe: new Stripe(key) } as const
}

const statusOf = (a: Stripe.Account) => (a.charges_enabled ? 'active' : 'pending')

export async function POST(request: NextRequest) {
  const s = await staffCompany()
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })
  const { supabase, user, company, stripe } = s
  try {
    let account = company.stripe_connect_account_id as string | null
    if (!account) {
      const created = await stripe.accounts.create({
        type: 'standard',
        email: (company.email as string | null) || user.email || undefined,
        business_profile: { name: (company.name as string | null) ?? undefined },
        metadata: { camperflow_company_id: company.id as string },
      })
      account = created.id
      const { error } = await supabase.rpc('set_company_connect', { p_account_id: account, p_status: 'pending' })
      if (error) throw new Error(error.message)
    }
    const origin = request.nextUrl.origin
    const link = await stripe.accountLinks.create({
      account,
      type: 'account_onboarding',
      refresh_url: `${origin}/en/staff/company?connect=refresh#payments`,
      return_url: `${origin}/en/staff/company?connect=return#payments`,
    })
    return NextResponse.json({ url: link.url })
  } catch (e) {
    console.error('[payments/connect] failed', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'connect_failed' }, { status: 502 })
  }
}

export async function GET() {
  const s = await staffCompany()
  if ('error' in s) return NextResponse.json({ error: s.error }, { status: s.status })
  const { supabase, company, stripe } = s
  const account = company.stripe_connect_account_id as string | null
  if (!account) return NextResponse.json({ status: 'none' })
  try {
    const a = await stripe.accounts.retrieve(account)
    const status = statusOf(a)
    if (status !== company.stripe_connect_status) {
      const { error } = await supabase.rpc('set_company_connect', { p_account_id: account, p_status: status })
      if (error) throw new Error(error.message)
    }
    return NextResponse.json({ status })
  } catch (e) {
    console.error('[payments/connect] check failed', e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'connect_failed', status: company.stripe_connect_status }, { status: 502 })
  }
}
