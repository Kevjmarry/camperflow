import type { SupabaseClient } from '@supabase/supabase-js'

// A company's files in Supabase Storage (account data lifecycle, migration 165). Every bucket keeps
// a company's files under a folder named after the company id, except vehicle-photos, which uses
// the vehicle id. Used by the nightly account clean-up (service role) to delete them.

export const COMPANY_FOLDER_BUCKETS = [
  'company-logos', 'checklist-evidence', 'checklist-id-documents', 'booking-documents',
  'legal-documents', 'extra-photos', 'guest-report-photos', 'company-documents',
] as const
export const VEHICLE_FOLDER_BUCKET = 'vehicle-photos'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Every file path under `prefix/` in a bucket (folders are walked; files have an id). */
export async function listFiles(sb: SupabaseClient, bucket: string, prefix: string): Promise<string[]> {
  if (!UUID_RE.test(prefix.split('/')[0] ?? '')) throw new Error(`refusing to list outside an id folder: ${bucket}/${prefix}`)
  const out: string[] = []
  const walk = async (dir: string) => {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await sb.storage.from(bucket).list(dir, { limit: 1000, offset })
      if (error) {
        if (dir === prefix && /not found/i.test(error.message)) return // bucket missing in this project: nothing to do
        throw new Error(`list ${bucket}/${dir}: ${error.message}`)
      }
      for (const item of data ?? []) {
        const path = `${dir}/${item.name}`
        if (item.id) out.push(path)
        else await walk(path)
      }
      if (!data || data.length < 1000) break
    }
  }
  await walk(prefix)
  return out
}

/** The folders that hold one company's files: [bucket, folder] pairs. */
export function companyFolders(companyId: string, vehicleIds: string[]): [string, string][] {
  if (!UUID_RE.test(companyId)) throw new Error('bad company id')
  return [
    ...COMPANY_FOLDER_BUCKETS.map((b) => [b, companyId] as [string, string]),
    ...vehicleIds.filter((v) => UUID_RE.test(v)).map((v) => [VEHICLE_FOLDER_BUCKET, v] as [string, string]),
  ]
}

/** Deletes every file of one company; returns how many were removed. */
export async function deleteCompanyFiles(sb: SupabaseClient, companyId: string, vehicleIds: string[]): Promise<number> {
  let removed = 0
  for (const [bucket, folder] of companyFolders(companyId, vehicleIds)) {
    const paths = await listFiles(sb, bucket, folder)
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100)
      const { error } = await sb.storage.from(bucket).remove(chunk)
      if (error) throw new Error(`remove ${bucket}/${folder}: ${error.message}`)
      removed += chunk.length
    }
  }
  return removed
}
