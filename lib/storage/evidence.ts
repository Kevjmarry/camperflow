import type { SupabaseClient } from '@supabase/supabase-js'
import { localPhotoUrl } from '@/lib/offline/outbox'

// Phase 0 (migration 104): checklist evidence storage.
//   checklist-evidence      vehicle photos (general, damage, flags). Public by link: the guest
//                           portal shows them to guests, who have no account.
//   checklist-id-documents  ID document photos (group 'id'). Private: staff of the company only,
//                           served through /api/staff/evidence-file.
// Path shape (both buckets): {company_id}/{booking_id}_{surname}/{checklist_type}/{group}/{file}.jpg
// The same path is used in both buckets, so moving a file does not change any stored reference.

export const EVIDENCE_BUCKET = 'checklist-evidence'
export const ID_DOCUMENTS_BUCKET = 'checklist-id-documents'

export type EvidenceGroup = 'general' | 'damage' | 'id' | 'flags'

/** True for an ID document photo path (4th path segment is the group). */
export function isIdDocumentPath(path: string): boolean {
  return path.split('/')[3] === 'id'
}

export function bucketForGroup(group: EvidenceGroup): string {
  return group === 'id' ? ID_DOCUMENTS_BUCKET : EVIDENCE_BUCKET
}

export function bucketForPath(path: string): string {
  return isIdDocumentPath(path) ? ID_DOCUMENTS_BUCKET : EVIDENCE_BUCKET
}

/** URL to show a photo to staff: ID photos through the staff-only route, others by public link. */
export function evidenceUrl(supabase: SupabaseClient, path: string): string {
  // Taken offline and not uploaded yet: show it from the device.
  const local = localPhotoUrl(path)
  if (local) return local
  if (isIdDocumentPath(path)) return `/api/staff/evidence-file?path=${encodeURIComponent(path)}`
  return supabase.storage.from(EVIDENCE_BUCKET).getPublicUrl(path).data.publicUrl
}

/**
 * Downloads an evidence photo with the caller's own (staff) session. ID photos come from the
 * private bucket, falling back to the old public copy until the company's photos are moved.
 */
export async function downloadEvidence(supabase: SupabaseClient, path: string): Promise<Uint8Array | null> {
  const buckets = isIdDocumentPath(path) ? [ID_DOCUMENTS_BUCKET, EVIDENCE_BUCKET] : [EVIDENCE_BUCKET]
  for (const bucket of buckets) {
    const { data, error } = await supabase.storage.from(bucket).download(path)
    if (!error && data) return new Uint8Array(await data.arrayBuffer())
  }
  return null
}
