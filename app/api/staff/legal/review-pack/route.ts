import { NextRequest, NextResponse } from 'next/server'
import { zipSync, strToU8 } from 'fflate'
import { getTranslations } from 'next-intl/server'
import { createClient } from '@/lib/supabase/server'
import { LEGAL_BUCKET, isTermsLocale } from '@/lib/legal/terms'
import { buildContractValues } from '@/lib/contracts/fields'
import { renderContractPdf } from '@/lib/contracts/renderPdf'
import { companySampleSource } from '@/lib/contracts/sampleSource'
import { CHECK_COLUMNS, CHECK_FIELDS } from '@/lib/onboarding/consistency'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// Lawyer review pack: one ZIP with the company's published T&Cs (PDF), its current contract
// templates (text) with a sample filled in from a made-up booking (PDF), its CamperFlow settings,
// a description of how contracts are signed and stored, and questions for the lawyer. Managers
// and admins only. Everything is read with the manager's own session, scoped by company id.
// Nothing is stored or sent. GET ?locale=sk|en|de|pl|cs (language of the texts in the pack).

export const runtime = 'nodejs'
export const maxDuration = 60

type Doc = { kind: string; variant: string | null; locale: string; version: number; title: string; storage_path: string | null; template_body: string | null }

const safe = (s: string) => s.normalize('NFKD').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'document'
const text = (s: string) => strToU8(s.replace(/\r?\n/g, '\r\n') + '\r\n') // CRLF so Windows Notepad shows lines

export async function GET(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, can_setup, active')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  if (!profile?.company_id || profile.active === false || !profileCanSetup(profile) /* 254: set-up rights */) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }
  const companyId = profile.company_id as string
  const locale = request.nextUrl.searchParams.get('locale')
  if (!isTermsLocale(locale)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  const [company, settings, live] = await Promise.all([
    supabase.from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('pickup_time, dropoff_time, final_payment_due_days, driver_min_age, driver_max_age, driver_min_licence_years, default_guest_language, id_photo_retention_days')
      .eq('id', companyId).maybeSingle(),
    supabase.from('legal_documents')
      .select('kind, variant, locale, version, title, storage_path, template_body')
      .eq('company_id', companyId).is('retired_at', null),
  ])
  const docs = ((live.data ?? []) as Doc[]).sort((a, b) => a.kind.localeCompare(b.kind) || a.locale.localeCompare(b.locale) || (a.variant ?? '').localeCompare(b.variant ?? ''))
  const terms = docs.filter((d) => d.kind === 'terms' && d.storage_path)
  const contracts = docs.filter((d) => d.kind === 'contract' && d.template_body)
  if (terms.length === 0 && contracts.length === 0) return NextResponse.json({ error: 'no_documents' }, { status: 404 })

  const name = (company.data?.name as string | null) || 'Company'

  // ?format=email: the email to the lawyer in the pack's language, naming the document versions.
  if (request.nextUrl.searchParams.get('format') === 'email') {
    const te = await getTranslations({ locale, namespace: 'lawyerPack' })
    const list = (ds: Doc[]) => ds.length ? ds.map((d) => `${d.title} v${d.version} (${d.locale.toUpperCase()})`).join(', ') : te('notPublished')
    return NextResponse.json({
      subject: te('email.subject', { company: name }),
      body: te('email.body', { company: name, terms: list(terms), contracts: list(contracts) }),
    }, { headers: { 'Cache-Control': 'no-store' } })
  }

  const t = await getTranslations({ locale, namespace: 'lawyerPack.pack' })
  const tf = await getTranslations({ locale, namespace: 'documentImport.fields' })
  const s = (settings.data ?? {}) as Record<string, unknown>
  const days = Number(s.id_photo_retention_days ?? 30)
  const files: Record<string, Uint8Array> = {}

  try {
    for (const d of terms) {
      const { data } = await supabase.storage.from(LEGAL_BUCKET).download(d.storage_path!)
      if (data) files[`1-terms/${safe(d.title)}-v${d.version}-${d.locale}.pdf`] = new Uint8Array(await data.arrayBuffer())
    }
    const samples = new Map<string, Awaited<ReturnType<typeof companySampleSource>>>()
    for (const d of contracts) {
      const base = `2-contracts/${d.variant ?? 'contract'}-${d.locale}-v${d.version}`
      files[`${base}-template.txt`] = text(d.template_body!)
      if (!samples.has(d.locale)) samples.set(d.locale, await companySampleSource(supabase, companyId, d.locale))
      const src = structuredClone(samples.get(d.locale)!)
      if (d.variant === 'company' && src.renter) src.renter.renter_type = 'company'
      const pdf = await renderContractPdf({ body: d.template_body!, values: buildContractValues(src), footer: 'SAMPLE · made-up booking' })
      files[`${base}-sample.pdf`] = pdf
    }

    const companyRow = (company.data ?? {}) as Record<string, unknown>
    const lines = CHECK_FIELDS.map((f) => {
      const { table, column } = CHECK_COLUMNS[f]
      const v = (table === 'companies' ? companyRow : s)[column]
      return `${tf(f)}: ${v === null || v === undefined || v === '' ? t('notSet') : String(v).replace(/^(\d{2}:\d{2}):\d{2}$/, '$1')}`
    })
    lines.push(`${t('retention')}: ${days}`, `${t('guestLanguage')}: ${String(s.default_guest_language ?? '-')}`)

    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long' }).format(new Date())
    files['README.txt'] = text(t('readme', { company: name, date }))
    files['3-settings.txt'] = text(`${t('settingsTitle', { company: name })}\n\n${lines.join('\n')}`)
    files['4-how-signing-works.txt'] = text(t('summary', { company: name, days }))
    files['5-questions.txt'] = text(t('questions', { days }))

    const zip = Buffer.from(zipSync(files, { level: 6 }))
    return new NextResponse(zip, {
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': `attachment; filename="review-pack-${safe(name)}.zip"`,
        'Cache-Control': 'no-store',
      },
    })
  } catch (err) {
    console.error('[legal/review-pack] failed', (err as Error).message)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
