import { createHash } from 'crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { LEGAL_BUCKET, MAX_TERMS_PDF_BYTES, isTermsLocale, termsPath } from '@/lib/legal/terms'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// Digital booking flow, Phase 1 (migration 105): a manager publishes a new T&C version.
// Runs with the manager's own session (no service-role key): the storage policy only lets
// managers write into their own company's folder, and publish_terms_version() checks the
// company and role again. The server computes the fingerprint, so it always matches the file.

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
  const companyId = profile?.company_id as string | undefined
  if (!companyId || !profileCanSetup(profile) /* 254: set-up rights */) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  const locale = form.get('locale')
  const title = String(form.get('title') ?? '').trim()
  const file = form.get('file')
  if (!isTermsLocale(locale) || title.length < 1 || title.length > 200 || !(file instanceof Blob)) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  if (file.size > MAX_TERMS_PDF_BYTES) return NextResponse.json({ error: 'too_large' }, { status: 413 })

  const bytes = Buffer.from(await file.arrayBuffer())
  if (bytes.length < 5 || bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    return NextResponse.json({ error: 'not_pdf' }, { status: 400 })
  }

  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const path = termsPath(companyId, locale, sha256)

  const { error: upError } = await supabase.storage
    .from(LEGAL_BUCKET)
    .upload(path, bytes, { contentType: 'application/pdf', upsert: false })
  // Same file uploaded before: the stored copy is identical (the name is its fingerprint).
  if (upError && !/exists|duplicate/i.test(upError.message)) {
    console.error('[legal/terms] upload failed', { companyId, error: upError.message })
    return NextResponse.json({ error: 'upload_failed' }, { status: 500 })
  }

  const { data, error } = await supabase.rpc('publish_terms_version', {
    p_locale: locale,
    p_title: title,
    p_storage_path: path,
    p_sha256: sha256,
  })
  if (error) {
    console.error('[legal/terms] publish failed', { companyId, error: error.message })
    return NextResponse.json({ error: 'publish_failed' }, { status: 500 })
  }
  return NextResponse.json(data)
}
