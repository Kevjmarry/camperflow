import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { checkTemplate } from '@/lib/contracts/template'
import { CONTRACT_BOXES, CONTRACT_FIELDS } from '@/lib/contracts/fields'
import { isTermsLocale } from '@/lib/legal/terms'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// Digital contracts (migrations 107/108): a manager publishes a new contract template version.
// Runs with the manager's own session; publish_contract_template() checks company and role again.
// Templates with unknown fields, extra codes the company doesn't have, or without both signature
// spots are refused before publishing.

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, can_setup')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  if (!profile?.company_id || !profileCanSetup(profile) /* 254: set-up rights */) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const input = (await request.json().catch(() => null)) as { variant?: unknown; locale?: unknown; title?: unknown; body?: unknown } | null
  const variant = input?.variant
  const title = typeof input?.title === 'string' ? input.title.trim() : ''
  const body = typeof input?.body === 'string' ? input.body.replace(/\r\n?/g, '\n') : ''
  if ((variant !== 'individual' && variant !== 'company') || !isTermsLocale(input?.locale) || title.length < 1 || title.length > 200) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  // Extras the template names must exist as contract codes on the Pricing page.
  const { data: charges } = await supabase
    .from('booking_charges').select('contract_code').eq('company_id', profile.company_id).not('contract_code', 'is', null)
  const codes = (charges ?? []).map((c) => c.contract_code as string)
  const problems = checkTemplate(body, { fields: CONTRACT_FIELDS, boxes: CONTRACT_BOXES, codes })
  if (problems.length) return NextResponse.json({ error: 'template_problems', problems }, { status: 400 })

  const { data, error } = await supabase.rpc('publish_contract_template', {
    p_variant: variant,
    p_locale: input!.locale,
    p_title: title,
    p_body: body,
  })
  if (error) {
    console.error('[legal/contracts] publish failed', { companyId: profile.company_id, error: error.message })
    return NextResponse.json({ error: 'publish_failed' }, { status: 500 })
  }
  return NextResponse.json(data)
}
