import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { EVIDENCE_BUCKET, ID_DOCUMENTS_BUCKET, isIdDocumentPath } from '@/lib/storage/evidence'
import { staffBookings } from '@/lib/supabase/staffBookings'

// Phase 0 (migration 104): one-off move of a company's existing ID document photos from the
// public evidence bucket to the private one (same path, so no reference changes).
// Called by an admin's browser after login (SecureIdPhotos); runs with their own session and
// only touches their own company's folder. Moves at most BATCH files per call; done when
// company_settings.id_photos_secured_at is set.

export const runtime = 'nodejs'
export const maxDuration = 60

const BATCH = 25
// Stop well before maxDuration: a slow storage call must not cut the run off mid-move.
const TIME_BUDGET_MS = 40_000

type Entry = string | { path?: string }
const pathOf = (e: Entry) => (typeof e === 'string' ? e : e?.path ?? '')

export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id, role, can_manage')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id as string | undefined
  if (!companyId || !(profile?.role === 'admin' || profile?.can_manage === true)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { data: settings } = await supabase
    .from('company_settings')
    .select('id_photos_secured_at')
    .eq('id', companyId)
    .maybeSingle()
  if (settings?.id_photos_secured_at) return NextResponse.json({ done: true, moved: 0, remaining: 0 })

  // All ID photo paths this company references.
  const [bookingsRes, activityRes] = await Promise.all([
    staffBookings(supabase).select('staff_metadata').eq('company_id', companyId),
    supabase.from('checklist_completion_activity').select('photo_path').eq('company_id', companyId).eq('photo_group', 'id'),
  ])
  if (bookingsRes.error || activityRes.error) {
    return NextResponse.json({ error: (bookingsRes.error ?? activityRes.error)!.message }, { status: 500 })
  }
  const paths = new Set<string>()
  for (const b of bookingsRes.data ?? []) {
    const meta = (b.staff_metadata ?? {}) as Record<string, { id?: Entry[] } | undefined>
    for (const key of ['handover_evidence_photos', 'return_evidence_photos']) {
      for (const e of meta[key]?.id ?? []) paths.add(pathOf(e))
    }
  }
  for (const a of activityRes.data ?? []) if (a.photo_path) paths.add(a.photo_path)
  const own = [...paths].filter((p) => p.startsWith(`${companyId}/`) && isIdDocumentPath(p))

  const startedAt = Date.now()
  let moved = 0
  let checked = 0
  for (const path of own) {
    if (moved >= BATCH || Date.now() - startedAt > TIME_BUDGET_MS) break
    checked++
    const { data: file, error: dlError } = await supabase.storage.from(EVIDENCE_BUCKET).download(path)
    if (dlError || !file) continue // already moved, or the file never existed
    const { error: upError } = await supabase.storage
      .from(ID_DOCUMENTS_BUCKET)
      .upload(path, file, { contentType: 'image/jpeg', upsert: true })
    if (upError) {
      console.error('[secure-id-photos] upload failed', { companyId, error: upError.message })
      return NextResponse.json({ error: 'upload_failed', moved }, { status: 500 })
    }
    const { error: rmError } = await supabase.storage.from(EVIDENCE_BUCKET).remove([path])
    if (rmError) {
      console.error('[secure-id-photos] remove failed', { companyId, error: rmError.message })
      return NextResponse.json({ error: 'remove_failed', moved }, { status: 500 })
    }
    moved++
  }

  const remaining = own.length - checked
  if (remaining === 0) {
    await supabase.from('company_settings').update({ id_photos_secured_at: new Date().toISOString() }).eq('id', companyId)
  }
  return NextResponse.json({ done: remaining === 0, moved, remaining })
}
