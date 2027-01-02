import { createHash } from 'crypto'
import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { LEGAL_BUCKET, MAX_TERMS_TITLE, MAX_TERMS_UPLOAD_BYTES, isPdfBytes, isTermsLocale, termsPath } from '@/lib/legal/terms'
import { profileCanSetup } from '@/lib/staff/setupPaths'

// "Publish a new version" on Setup → Terms & contracts. The browser has already uploaded the PDF
// to legal-documents under its fingerprint ({company}/terms/{lang}/{sha256}.pdf). Here, with the
// manager's own session (no service-role key): re-read the stored file, check it is a PDF of at
// most 10 MB whose fingerprint matches its name, refuse a title already used for that language or
// the file that is already current, then publish with publish_terms_version (105), which retires
// the previous current version and adds the new one in one transaction. Old rows and PDFs are
// never changed. The file never goes to the document-reading (OpenAI) flow.

export const runtime = 'nodejs'

const fail = (error: string, status: number) => NextResponse.json({ error }, { status })

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return fail('unauthorized', 401)

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage, can_setup')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id as string | undefined
  if (!companyId || !profileCanSetup(profile) /* 254: set-up rights */) return fail('forbidden', 403)

  const body = (await request.json().catch(() => null)) as { locale?: unknown; title?: unknown; sha256?: unknown } | null
  const locale = body?.locale
  const title = typeof body?.title === 'string' ? body.title.trim() : ''
  const sha256 = typeof body?.sha256 === 'string' ? body.sha256 : ''
  if (!isTermsLocale(locale) || title.length < 1 || title.length > MAX_TERMS_TITLE || !/^[0-9a-f]{64}$/.test(sha256)) {
    return fail('invalid_input', 400)
  }

  const { data: same, error: sameError } = await supabase
    .from('legal_documents')
    .select('id')
    .eq('company_id', companyId).eq('kind', 'terms').eq('locale', locale).eq('title', title)
    .limit(1)
  if (sameError) return fail('publish_failed', 500)
  if ((same ?? []).length > 0) return fail('title_taken', 409)

  const path = termsPath(companyId, locale, sha256)
  const { data: blob, error: readError } = await supabase.storage.from(LEGAL_BUCKET).download(path)
  if (readError || !blob) return fail('file_missing', 400)
  if (blob.size > MAX_TERMS_UPLOAD_BYTES) return fail('too_large', 413)
  const bytes = Buffer.from(await blob.arrayBuffer())
  if (!isPdfBytes(bytes)) return fail('not_pdf', 400)
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) return fail('hash_mismatch', 400)

  const { data, error } = await supabase.rpc('publish_terms_version', {
    p_locale: locale, p_title: title, p_storage_path: path, p_sha256: sha256,
  })
  if (error) {
    console.error('[legal/terms/publish] publish failed', { companyId, error: error.message })
    return fail('publish_failed', 500)
  }
  const out = data as { id: string; version: number; unchanged: boolean }
  // The same file is already the current version: nothing was published.
  if (out.unchanged) return fail('same_file', 409)

  const { data: row } = await supabase.from('legal_documents').select('published_at')
    .eq('id', out.id).eq('company_id', companyId).maybeSingle()
  return NextResponse.json({ id: out.id, version: out.version, published_at: row?.published_at ?? null })
}
