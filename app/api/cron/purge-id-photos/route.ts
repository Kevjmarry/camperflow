/**
 * GET /api/cron/purge-id-photos  (Vercel cron, nightly)
 *
 * Deletes ID document photos (checklist group 'id') of finished trips once the company's
 * retention period has passed (company_settings.id_photo_retention_days, migration 129), then
 * stamps bookings.id_photos_deleted_at. Contracts, PDFs and renter details are not touched.
 *
 * Uses the service-role key (approved 2026-12-05 for this job only): Supabase deletes storage
 * files only through the storage API. It touches nothing but `…/{checklist}/id/` folders.
 * Secured by CRON_SECRET, like /api/cron/sync-calendars.
 */

import { NextRequest, NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/server'
import { withCronRun } from '@/lib/cron/recordRun'
import { EVIDENCE_BUCKET, ID_DOCUMENTS_BUCKET } from '@/lib/storage/evidence'
import { ID_PHOTO_RETENTION, companyNow, isBookingFolder, isIdPhotosDue } from '@/lib/privacy/idPhotoRetention'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_BOOKINGS_PER_RUN = 300
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Service = ReturnType<typeof createServiceClient>

/** Paths of every ID photo of one booking in one bucket: {company}/{booking}_*\/{checklist}/id/{file}. */
async function idPhotoPaths(sb: Service, bucket: string, companyId: string, bookingId: string): Promise<string[]> {
  const paths: string[] = []
  const { data: folders, error } = await sb.storage.from(bucket).list(companyId, { limit: 100, search: bookingId })
  if (error) throw new Error(`list ${bucket}/${companyId}: ${error.message}`)
  for (const f of folders ?? []) {
    if (f.id || !isBookingFolder(f.name, bookingId)) continue // files have an id; folders don't
    const bookingDir = `${companyId}/${f.name}`
    const { data: stages, error: e2 } = await sb.storage.from(bucket).list(bookingDir, { limit: 100 })
    if (e2) throw new Error(`list ${bucket}/${bookingDir}: ${e2.message}`)
    for (const s of stages ?? []) {
      if (s.id) continue
      const idDir = `${bookingDir}/${s.name}/id`
      const { data: files, error: e3 } = await sb.storage.from(bucket).list(idDir, { limit: 1000 })
      if (e3) throw new Error(`list ${bucket}/${idDir}: ${e3.message}`)
      for (const file of files ?? []) if (file.id) paths.push(`${idDir}/${file.name}`)
    }
  }
  return paths
}

async function run(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim()
  const authHeader = (request.headers.get('authorization') ?? '').trim()
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sb = createServiceClient()
  const now = new Date()

  const { data: settings, error: sErr } = await sb.from('company_settings').select('id, id_photo_retention_days, demo_frozen_date')
  if (sErr) return NextResponse.json({ error: sErr.message }, { status: 500 })
  // Demo companies run on their frozen demo date, like the rest of the app.
  const clock = new Map((settings ?? []).map((s) => [s.id as string, companyNow(s.demo_frozen_date as string | null, now)]))
  const retention = new Map((settings ?? []).map((s) => [s.id as string, (s.id_photo_retention_days as number) ?? ID_PHOTO_RETENTION.default]))

  // Finished trips that ended at least the shortest possible period ago; filtered per company below.
  const cutoff = new Date(now.getTime() - ID_PHOTO_RETENTION.min * 86_400_000).toISOString()
  const { data: bookings, error: bErr } = await sb
    .from('bookings')
    .select('id, company_id, status, pickup_at, return_at, id_photos_deleted_at')
    .is('id_photos_deleted_at', null)
    .in('status', ['completed', 'cancelled'])
    .lt('return_at', cutoff)
    .order('return_at', { ascending: true })
    .limit(2000)
  if (bErr) return NextResponse.json({ error: bErr.message }, { status: 500 })

  const due = (bookings ?? [])
    .filter((b) => UUID_RE.test(b.id) && UUID_RE.test(b.company_id))
    .filter((b) => isIdPhotosDue(b, retention.get(b.company_id) ?? ID_PHOTO_RETENTION.default, clock.get(b.company_id) ?? now))
    .slice(0, MAX_BOOKINGS_PER_RUN)

  let cleared = 0, files = 0
  const failures: string[] = []
  for (const b of due) {
    try {
      for (const bucket of [ID_DOCUMENTS_BUCKET, EVIDENCE_BUCKET]) { // old public copies too, until moved
        const paths = await idPhotoPaths(sb, bucket, b.company_id, b.id)
        for (let i = 0; i < paths.length; i += 100) {
          const { error } = await sb.storage.from(bucket).remove(paths.slice(i, i + 100))
          if (error) throw new Error(`remove ${bucket}: ${error.message}`)
        }
        files += paths.length
      }
      const { error } = await sb.from('bookings').update({ id_photos_deleted_at: now.toISOString() })
        .eq('id', b.id).eq('company_id', b.company_id)
      if (error) throw new Error(`stamp: ${error.message}`)
      cleared++
    } catch (e) {
      failures.push(b.id)
      console.error('[purge-id-photos]', b.id, (e as Error).message)
    }
  }

  console.log(`[purge-id-photos] bookings=${cleared} files=${files} failed=${failures.length}`)
  return NextResponse.json({ bookings: cleared, files, failed: failures.length })
}

export const GET = withCronRun('purge-id-photos', run)
