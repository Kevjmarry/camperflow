import { NextRequest, NextResponse } from 'next/server'
import { createClient as createServerClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/server'
import { isPlanKey } from '@/lib/billing/catalog'
import { addStarterItems } from '@/lib/pricing/starterItems'
import { overLimit, visitorKey } from '@/lib/address/limit'

// Launch security (226 pass): at most 10 sign-up attempts per visitor per 15 minutes (per server
// instance, a brake against scripted sign-ups; a person retrying a few times is never stopped).
const SIGNUP_MAX = 10
const SIGNUP_WINDOW_MS = 15 * 60_000

export async function POST(request: NextRequest) {
  if (overLimit(`signup:${visitorKey(request.headers)}`, SIGNUP_MAX, SIGNUP_WINDOW_MS)) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 })
  }
  try {
    const body = await request.json()
    const { full_name: rawName, company_name: rawCompany, email: rawEmail, password } = body
    // The plan clicked on the website (160): only remembered, so Your plan starts on it.
    const intendedPlan = isPlanKey(body?.plan) ? body.plan : null

    const full_name = typeof rawName === 'string' ? rawName.trim() : ''
    const company_name = typeof rawCompany === 'string' ? rawCompany.trim() : ''
    const email = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase() : ''
    // Epic setup (item 34): the company's public email (guests see it); the login email if not given.
    const rawCompanyEmail = typeof body?.company_email === 'string' ? body.company_email.trim().toLowerCase() : ''
    const company_email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawCompanyEmail) && rawCompanyEmail.length <= 254 ? rawCompanyEmail : email

    if (!full_name || !company_name || !email || !password) {
      return NextResponse.json({ error: 'All fields are required' }, { status: 400 })
    }

    if (typeof password !== 'string' || password.length < 8) {
      return NextResponse.json({ error: 'Password must be at least 8 characters' }, { status: 400 })
    }

    const siteUrl = process.env.NEXT_PUBLIC_SITE_URL || 'https://app.camperflow.io'
    const supabase = await createServerClient()
    const { data: authData, error: signUpError } = await supabase.auth.signUp({
      email,
      password,
      options: {
        // setup_help: the "Let CamperFlow set up my account" tick (232); the app turns support
        // access on at the first sign-in, as the company's own admin (SetupHelpConsent).
        data: { full_name, ...(body?.setup_help === true ? { setup_help: true } : {}) },
        emailRedirectTo: `${siteUrl}/api/auth/confirm`,
      },
    })

    if (signUpError) {
      return NextResponse.json({ error: signUpError.message }, { status: 400 })
    }

    const user = authData.user
    if (!user) {
      return NextResponse.json({ error: 'Signup failed' }, { status: 500 })
    }

    // Supabase returns empty identities array when the email is already registered
    if (user.identities && user.identities.length === 0) {
      return NextResponse.json({ error: 'email_taken' }, { status: 409 })
    }

    const spaceIdx = full_name.indexOf(' ')
    const first_name = spaceIdx === -1 ? full_name : full_name.slice(0, spaceIdx)
    const last_name = spaceIdx === -1 ? null : full_name.slice(spaceIdx + 1) || null

    const company_id = crypto.randomUUID()
    const adminClient = createServiceClient()

    const { error: companyError } = await adminClient
      .from('companies')
      .insert({ id: company_id, name: company_name, email: company_email, subscription_plan: intendedPlan })

    if (companyError) {
      await adminClient.auth.admin.deleteUser(user.id).catch(() => {})
      return NextResponse.json({ error: 'Failed to create company' }, { status: 500 })
    }

    const { error: settingsError } = await adminClient
      .from('company_settings')
      .insert({
        id: company_id,
        name: company_name,
        primary_color: '#368F8B',
        secondary_color: '#BC8235',
        accent_color: '#0A0A0A',
      })

    if (settingsError) {
      await adminClient.auth.admin.deleteUser(user.id).catch(() => {})
      try { await adminClient.from('companies').delete().eq('id', company_id) } catch {}
      return NextResponse.json({ error: 'Failed to create company settings' }, { status: 500 })
    }

    const { error: profileError } = await adminClient
      .from('staff_profiles')
      .insert({
        auth_user_id: user.id,
        company_id,
        name: full_name,
        first_name,
        last_name,
        email,
        role: 'admin',
        can_manage: true,
        can_clean: false,
        can_mechanical: false,
        active: true,
      })

    if (profileError) {
      await adminClient.auth.admin.deleteUser(user.id).catch(() => {})
      try { await adminClient.from('company_settings').delete().eq('id', company_id) } catch {}
      try { await adminClient.from('companies').delete().eq('id', company_id) } catch {}
      return NextResponse.json({ error: 'Failed to create staff profile' }, { status: 500 })
    }

    const { error: metaError } = await adminClient.auth.admin.updateUserById(user.id, {
      app_metadata: { company_id },
    })
    if (metaError) {
      console.error('[signup] failed to set app_metadata.company_id user=%s error=%s', user.id, metaError.message)
    }

    const { error: tplError } = await adminClient.rpc(
      'provision_default_checklist_templates',
      { p_company_id: company_id },
    )
    if (tplError) {
      console.error('[signup] provision_default_checklist_templates failed company_id=%s code=%s message=%s', company_id, tplError.code, tplError.message)
    }

    // Starter fees, included items and extras (no prices; Kevin 2026-12-15), like the default checklists.
    try {
      const starter = await addStarterItems(adminClient, company_id)
      if (starter.error) console.error('[signup] starter items failed company_id=%s error=%s', company_id, starter.error)
    } catch (e) {
      console.error('[signup] starter items failed company_id=%s', company_id, e)
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Signup route error:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
