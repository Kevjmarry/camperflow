import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { TEMPLATE_MAX } from '@/lib/contracts/template'
import { buildContractValues } from '@/lib/contracts/fields'
import { companySampleSource } from '@/lib/contracts/sampleSource'
import { renderContractPdf } from '@/lib/contracts/renderPdf'
import { isTermsLocale } from '@/lib/legal/terms'

// Digital contracts (migrations 107/108): renders a template (saved or not) with a made-up booking,
// using the company's own contract defaults (pickup place and times) and extra codes, so managers
// can check the layout before publishing. Questions for staff (ask.*) show their default or a
// dotted line. The T&C version and date are the company's current ones. Nothing is stored.

export const runtime = 'nodejs'

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  if (!profile?.company_id || !(profile.role === 'admin' || profile.can_manage === true)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const input = (await request.json().catch(() => null)) as { locale?: unknown; body?: unknown; variant?: unknown } | null
  const body = typeof input?.body === 'string' ? input.body : ''
  if (!isTermsLocale(input?.locale) || body.trim().length < 1 || body.length > TEMPLATE_MAX) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const locale = input!.locale as string
  const src = await companySampleSource(supabase, profile.company_id, locale)
  // A Company template previews the sample company as the renter (as the lawyer review pack does).
  if (input?.variant === 'company' && src.renter) src.renter.renter_type = 'company'
  // An Individual template previews a private person: no company details (as a real individual booking).
  else if (src.renter) Object.assign(src.renter, { company_name: null, company_ico: null, company_dic: null, company_ic_dph: null, represented_by: null })

  // {{terms.version}} / {{terms.effective_date}}: the company's current T&C in the template's
  // language, else in its default guest language (noted in the footer), so the preview shows what
  // a contract without a stored acceptance prints. No version at all: the sample values stay.
  let footer = 'PREVIEW · sample booking'
  const current = async (l: string) => (await supabase.from('legal_documents').select('title, published_at')
    .eq('company_id', profile.company_id).eq('kind', 'terms').eq('locale', l).is('retired_at', null).maybeSingle()).data
  let terms = await current(locale)
  if (!terms) {
    const { data: s } = await supabase.from('company_settings').select('default_guest_language')
      .eq('id', profile.company_id).maybeSingle()
    const fallback = isTermsLocale(s?.default_guest_language) && s.default_guest_language !== locale ? s.default_guest_language : null
    terms = fallback ? await current(fallback) : null
    footer += terms
      ? ` · T&C: ${fallback!.toUpperCase()} version used (no ${locale.toUpperCase()} version published)`
      : ' · T&C: sample values (no version published)'
  }
  if (terms) src.terms = { title: terms.title, publishedAt: terms.published_at }

  try {
    const pdf = await renderContractPdf({ body, values: buildContractValues(src), footer })
    return new NextResponse(Buffer.from(pdf), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="contract-preview.pdf"', 'Cache-Control': 'no-store' },
    })
  } catch (err) {
    console.error('[legal/contracts/preview] render failed', err)
    return NextResponse.json({ error: 'render_failed' }, { status: 500 })
  }
}
