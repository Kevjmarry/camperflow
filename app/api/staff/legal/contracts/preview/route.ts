import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { TEMPLATE_MAX } from '@/lib/contracts/template'
import { buildContractValues, sampleContractSource } from '@/lib/contracts/fields'
import { renderContractPdf } from '@/lib/contracts/renderPdf'
import { isTermsLocale } from '@/lib/legal/terms'

// Digital contracts (migrations 107/108): renders a template (saved or not) with a made-up booking,
// using the company's own contract defaults (pickup place and times) and extra codes, so managers
// can check the layout before publishing. Questions for staff (ask.*) show their default or a
// dotted line. Nothing is stored.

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

  const input = (await request.json().catch(() => null)) as { locale?: unknown; body?: unknown } | null
  const body = typeof input?.body === 'string' ? input.body : ''
  if (!isTermsLocale(input?.locale) || body.trim().length < 1 || body.length > TEMPLATE_MAX) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const { data: settings } = await supabase
    .from('company_settings')
    .select('company_timezone, contract_pickup_place, contract_pickup_time, contract_return_time')
    .eq('id', profile.company_id)
    .maybeSingle()
  let timeZone = settings?.company_timezone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }

  // The sample books the company's own extra codes, so {{extra.CODE…}} show filled in.
  const { data: charges } = await supabase
    .from('booking_charges').select('contract_code, kind, name_i18n, catalog_extra_id, calc, amount')
    .eq('company_id', profile.company_id).not('contract_code', 'is', null)
  const own = (charges ?? []).map((c) => ({
    code: c.contract_code as string,
    kind: c.kind as 'fee' | 'extra' | 'package',
    name: (c.name_i18n as Record<string, string> | null)?.[input!.locale as string] || (c.name_i18n as Record<string, string> | null)?.en || c.catalog_extra_id || c.contract_code,
    amount: c.calc === 'percent' ? 0 : Number(c.amount) * (c.calc === 'per_unit' ? 12 : 1),
  }))
  const src = sampleContractSource(input!.locale as string, timeZone, { charges: own })
  if (settings?.contract_pickup_place) src.defaults.pickupPlace = settings.contract_pickup_place
  if (settings?.contract_pickup_time) src.defaults.pickupTime = settings.contract_pickup_time
  if (settings?.contract_return_time) src.defaults.returnTime = settings.contract_return_time

  try {
    const pdf = await renderContractPdf({ body, values: buildContractValues(src), footer: 'PREVIEW · sample booking' })
    return new NextResponse(Buffer.from(pdf), {
      headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': 'inline; filename="contract-preview.pdf"', 'Cache-Control': 'no-store' },
    })
  } catch (err) {
    console.error('[legal/contracts/preview] render failed', err)
    return NextResponse.json({ error: 'render_failed' }, { status: 500 })
  }
}
