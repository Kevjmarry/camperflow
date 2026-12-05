import type { SupabaseClient } from '@supabase/supabase-js'

// Guest portal PR 5 (migration 123): problem reports, out-of-hours return and lost & found.

export type ReportKind = 'problem' | 'self_return' | 'lost_item' | 'pickup_photos' | 'return_photos'
export type ReportStatus = 'open' | 'handled' | 'found' | 'not_found'
export const GUEST_REPORT_BUCKET = 'guest-report-photos'
export const MAX_PHOTOS: Record<ReportKind, number> = { problem: 6, self_return: 8, lost_item: 2, pickup_photos: 8, return_photos: 8 }
export const MIN_PHOTOS: Record<ReportKind, number> = { problem: 0, self_return: 4, lost_item: 0, pickup_photos: 2, return_photos: 2 }
export const isVehiclePhotos = (k: ReportKind) => k === 'pickup_photos' || k === 'return_photos'
export const FUEL_LEVELS = ['empty', 'quarter', 'half', 'three_quarters', 'full'] as const

export interface GuestReport {
  id: string
  kind: ReportKind
  status: ReportStatus
  created_at: string
  details: Record<string, unknown>
  photo_count: number
  staff_reply: string | null
  handled_at: string | null
}

export interface GuestReportsResult {
  phone: string | null
  problem_open: boolean
  lost_open: boolean
  self_return_open: boolean
  pickup_photos_open?: boolean
  return_photos_open?: boolean
  self_return_instructions: string | null
  reports: GuestReport[]
}

/** Shrinks a photo to at most 1600 px on the long side, as JPEG (keeps uploads small on mobile data). */
export async function shrinkPhoto(file: File, maxSide = 1600): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.round(bitmap.width * scale)
    canvas.height = Math.round(bitmap.height * scale)
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    bitmap.close()
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8))
    return blob ?? file
  } catch {
    return file // the browser can't decode it (e.g. HEIC on some phones): upload as it is
  }
}

/**
 * Uploads the guest's photos: first a ticket per photo from the database (token-checked), then each
 * file to its ticketed path. Returns the paths to send with the report, or an error code.
 */
export async function uploadGuestPhotos(
  supabase: SupabaseClient, code: string, token: string, kind: ReportKind | 'trip_photo', files: File[],
): Promise<{ paths: string[] } | { error: string }> {
  if (files.length === 0) return { paths: [] }
  const { data, error } = await supabase.rpc('guest_photo_ticket', { p_code: code, p_token: token, p_kind: kind, p_count: files.length })
  const r = data as { ok?: boolean; error?: string; paths?: string[] } | null
  if (error || !r?.ok || !r.paths) return { error: r?.error ?? 'generic' }
  for (let i = 0; i < files.length; i++) {
    const blob = await shrinkPhoto(files[i])
    const up = await supabase.storage.from(GUEST_REPORT_BUCKET).upload(r.paths[i], blob, {
      contentType: blob.type || 'image/jpeg', upsert: false,
    })
    if (up.error) return { error: 'upload' }
  }
  return { paths: r.paths }
}
