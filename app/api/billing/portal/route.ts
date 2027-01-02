import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@/lib/supabase/server'
import { isSupportSession } from '@/lib/staff/supportGuard'
import { profileCanSetup } from '@/lib/staff/setupPaths'

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url)
    const returnPath = searchParams.get('returnPath') ?? '/en/staff/settings/billing'
    const safeReturnPath = /^\/[a-z]{2}\/staff\//.test(returnPath)
      ? returnPath
      : '/en/staff/settings/billing'

    const supabase = await createClient()
    const { data: { user }, error: authError } = await supabase.auth.getUser()

    if (authError || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    if (await isSupportSession(supabase, user.id)) {
      return NextResponse.json({ error: 'support_not_allowed' }, { status: 403 })
    }

    const { data: profile } = await supabase
      .from('staff_profiles')
      .select('company_id, role, can_manage, can_setup')
      .eq('auth_user_id', user.id)
      .maybeSingle()

    if (!profile) {
      return NextResponse.json({ error: 'Staff profile not found' }, { status: 403 })
    }

    if (!profileCanSetup(profile) /* 254: set-up rights */) {
      return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
    }

    const { data: company } = await supabase
      .from('companies')
      .select('stripe_customer_id')
      .eq('id', profile.company_id)
      .maybeSingle()

    if (!company?.stripe_customer_id) {
      return NextResponse.json(
        { error: 'No billing account found. Please contact support.' },
        { status: 400 }
      )
    }

    const stripeKey = process.env.STRIPE_SECRET_KEY
    if (!stripeKey) {
      return NextResponse.json({ error: 'Billing is not configured' }, { status: 500 })
    }

    const stripe = new Stripe(stripeKey)
    const siteUrl = process.env.NODE_ENV === 'development'
      ? 'http://localhost:3000'
      : (process.env.NEXT_PUBLIC_SITE_URL || 'https://app.camperflow.io')

    // Invoices and payment methods only. Plan changes go through "Your plan" (/api/billing/change):
    // the portal's plan switch changes one subscription line and would leave the add-on line at the
    // old plan size, so the subscription_update flow is no longer offered (2026-12-26).
    const portalSession = await stripe.billingPortal.sessions.create({
      customer: company.stripe_customer_id,
      return_url: `${siteUrl}${safeReturnPath}`,
    })

    return NextResponse.redirect(portalSession.url)
  } catch (error) {
    console.error('[billing/portal] error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
