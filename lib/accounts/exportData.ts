import type { SupabaseClient } from '@supabase/supabase-js'
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from 'fflate'
import { COMPANY_FOLDER_BUCKETS, VEHICLE_FOLDER_BUCKET } from '@/lib/accounts/companyFiles'

// "Export my data" (Company → Advanced, admins only): a ZIP of everything the company has in
// CamperFlow, built in the admin's browser (a server response is capped at ~4.5 MB on Vercel).
// Records: one JSON file per table, read as the signed-in admin (row-level security) AND filtered
// by the company id (or, for tables without one, by the ids of the company's own parent rows).
// Every row that carries a company_id is checked again before it goes into the ZIP.
// Files: only from the company's own folders (company id; vehicle-photos: the company's vehicle ids).

/** Tables with a company_id column (live list, 2026-12-12), minus internal queues and demo backups. */
export const COMPANY_TABLES = [
  'booking_addon_requests', 'booking_arrival_details', 'booking_charge_overrides', 'booking_charges',
  'booking_checklist_items', 'booking_checklists', 'booking_drivers', 'booking_equipment_checks',
  'booking_extras', 'booking_extras_log', 'booking_import_links', 'booking_package_items', 'booking_payments',
  'booking_renters', 'booking_requests', 'booking_slots', 'bookings',
  'checklist_completion_activity', 'checklist_events', 'checklist_instances', 'checklist_templates',
  'company_addons', 'company_notification_settings', 'compliance_types',
  'contract_events', 'contract_paper_scans', 'contract_signatures', 'contracts',
  'customer_offer_sends', 'customers', 'equipment_holds', 'extra_approvals', 'extra_categories', 'extra_units', 'extras',
  'guest_feedback', 'guest_reports', 'guest_trip_photos', 'import_jobs', 'import_rows', 'issue_flags',
  'legal_documents', 'legal_reviews', 'payment_reminders', 'rate_season_ranges', 'rate_seasons', 'rentals',
  'staff_notification_prefs', 'staff_profiles', 'staff_tasks', 'static_pages', 'terms_acceptances',
  'vehicle_blocks', 'vehicle_ical_exports', 'vehicle_import_aliases', 'vehicle_issues', 'vehicle_rates', 'vehicles', 'vouchers', 'workshop_jobs',
] as const

/** Left out on purpose: delivery queues, device subscriptions, counters and secret setup links (no business data). */
export const INTERNAL_TABLES = [
  'guest_photo_tickets', 'guest_push_outbox', 'guest_push_subscriptions', 'payment_number_counters',
  'push_outbox', 'push_subscriptions', 'webmaster_links',
] as const

/** Tables without company_id: read through the company's own parent rows. */
export const CHILD_TABLES: { table: string; column: string; parent: string }[] = [
  { table: 'checklist_instance_items', column: 'instance_id', parent: 'checklist_instances' },
  { table: 'checklist_reopen_history', column: 'checklist_instance_id', parent: 'checklist_instances' },
  { table: 'checklist_template_items', column: 'template_id', parent: 'checklist_templates' },
  { table: 'checklist_template_sections', column: 'template_id', parent: 'checklist_templates' },
  { table: 'checklist_items', column: 'checklist_template_id', parent: 'checklist_templates' },
  { table: 'checklist_completions', column: 'booking_id', parent: 'bookings' },
  { table: 'vehicle_calendar_sources', column: 'vehicle_id', parent: 'vehicles' },
  { table: 'vehicle_compliance', column: 'vehicle_id', parent: 'vehicles' },
  { table: 'checklist_submissions', column: 'rental_id', parent: 'rentals' },
  { table: 'issues', column: 'rental_id', parent: 'rentals' },
  { table: 'photos', column: 'rental_id', parent: 'rentals' },
  { table: 'signatures', column: 'rental_id', parent: 'rentals' },
  { table: 'checklist_answers', column: 'checklist_submission_id', parent: 'checklist_submissions' },
]

type Row = Record<string, unknown>
export type ExportProgress = { step: 'records' | 'files' | 'zip'; done: number; total: number }

const PAGE = 1000

type Query = ReturnType<ReturnType<SupabaseClient['from']>['select']>

/** Every row a filter matches, 1000 at a time (ordered by id where the table has one). */
async function readAll(sb: SupabaseClient, table: string, filter: (q: Query) => Query): Promise<Row[]> {
  const rows: Row[] = []
  let ordered = true
  for (let from = 0; ; from += PAGE) {
    let q = filter(sb.from(table).select('*'))
    if (ordered) q = q.order('id')
    const { data, error } = await q.range(from, from + PAGE - 1)
    if (error && ordered && from === 0 && /column .*id.* does not exist/i.test(error.message)) { ordered = false; from -= PAGE; continue }
    if (error) throw new Error(error.message)
    rows.push(...((data ?? []) as Row[]))
    if (!data || data.length < PAGE) return rows
  }
}

/** Rows that point at another company never go into the export. */
export function ownRowsOnly(rows: Row[], companyId: string): { rows: Row[]; dropped: number } {
  const own = rows.filter((r) => !('company_id' in r) || r.company_id === companyId)
  return { rows: own, dropped: rows.length - own.length }
}

const DOWNLOADS_AT_ONCE = 6

/**
 * The files of one company, from export_company_files() (migration 166: one query, the caller's
 * own company, admins only): everything under its own folder in each bucket, and under its own
 * vehicles' folders in vehicle-photos. Any other path is refused here as well.
 */
export async function listCompanyExportFiles(sb: SupabaseClient, companyId: string, vehicleIds: string[]): Promise<{ files: [string, string][]; notes: string[] }> {
  const files: [string, string][] = []
  const notes: string[] = []
  const rows: { bucket: string; path: string }[] = []
  for (let from = 0; ; from += PAGE) { // the API returns at most 1000 rows per request
    const { data, error } = await sb.rpc('export_company_files').range(from, from + PAGE - 1)
    if (error) return { files, notes: [`files: not included (${error.message})`] }
    rows.push(...((data ?? []) as { bucket: string; path: string }[]))
    if (!data || data.length < PAGE) break
  }
  for (const { bucket, path } of rows) {
    const top = path.split('/')[0]
    const own = bucket === VEHICLE_FOLDER_BUCKET
      ? vehicleIds.includes(top)
      : (COMPANY_FOLDER_BUCKETS as readonly string[]).includes(bucket) && top === companyId
    if (own) files.push([bucket, path])
    else notes.push(`refused a file outside the company's folders: ${bucket}`)
  }
  return { files, notes }
}

/** `includeFiles: false` leaves the files out (records and README only). */
export async function buildCompanyExport(sb: SupabaseClient, companyId: string, onProgress?: (p: ExportProgress) => void, opts: { includeFiles?: boolean } = {}): Promise<Blob> {
  const chunks: Uint8Array[] = []
  let zipError: Error | null = null
  const zip = new Zip((err, chunk) => { if (err) zipError = err; else chunks.push(chunk) })
  const addText = (name: string, text: string) => { const f = new ZipDeflate(name, { level: 6 }); zip.add(f); f.push(strToU8(text), true) }
  const notes: string[] = []
  const counts: Record<string, number> = {}
  const ids: Record<string, string[]> = {}

  // The company itself.
  const own: [string, string][] = [['companies', 'id'], ['company_settings', 'id']]
  const total = own.length + COMPANY_TABLES.length + CHILD_TABLES.length
  let done = 0
  const tick = () => onProgress?.({ step: 'records', done: ++done, total })
  for (const [table, col] of own) {
    try {
      const rows = await readAll(sb, table, (q) => q.eq(col, companyId))
      counts[table] = rows.length
      addText(`records/${table}.json`, JSON.stringify(rows, null, 2))
    } catch (e) { notes.push(`${table}: not included (${(e as Error).message})`) }
    tick()
  }

  for (const table of COMPANY_TABLES) {
    try {
      const { rows, dropped } = ownRowsOnly(await readAll(sb, table, (q) => q.eq('company_id', companyId)), companyId)
      if (dropped) notes.push(`${table}: ${dropped} row(s) of another company were refused`)
      counts[table] = rows.length
      ids[table] = rows.map((r) => String(r.id ?? '')).filter(Boolean)
      if (rows.length) addText(`records/${table}.json`, JSON.stringify(rows, null, 2))
    } catch (e) { notes.push(`${table}: not included (${(e as Error).message})`) }
    tick()
  }

  for (const { table, column, parent } of CHILD_TABLES) {
    const parentIds = ids[parent] ?? []
    if (!parentIds.length) { tick(); continue }
    try {
      const rows: Row[] = []
      for (let i = 0; i < parentIds.length; i += 100) {
        const slice = parentIds.slice(i, i + 100)
        rows.push(...(await readAll(sb, table, (q) => q.in(column, slice))))
      }
      const mine = rows.filter((r) => parentIds.includes(String(r[column])))
      counts[table] = mine.length
      ids[table] = mine.map((r) => String(r.id ?? '')).filter(Boolean)
      if (mine.length) addText(`records/${table}.json`, JSON.stringify(mine, null, 2))
    } catch (e) { notes.push(`${table}: not included (${(e as Error).message})`) }
    tick()
  }

  // Files: only the company's own folders, downloaded a few at a time.
  const { files, notes: fileNotes } = await listCompanyExportFiles(sb, companyId, ids.vehicles ?? [])
  notes.push(...fileNotes)
  const toDownload = opts.includeFiles === false ? [] : files
  let fileCount = 0
  let next = 0
  const download = async () => {
    while (next < toDownload.length) {
      const [bucket, path] = toDownload[next++]
      let blob: Blob | null = null
      const dl = await sb.storage.from(bucket).download(path)
      if (!dl.error && dl.data) blob = dl.data
      else {
        const res = await fetch(sb.storage.from(bucket).getPublicUrl(path).data.publicUrl).catch(() => null)
        if (res?.ok) blob = await res.blob()
      }
      if (!blob) { notes.push(`file not readable: ${bucket}/${path}`); continue }
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const f = new ZipPassThrough(`files/${bucket}/${path}`)
      zip.add(f)
      f.push(bytes, true)
      onProgress?.({ step: 'files', done: ++fileCount, total: toDownload.length })
    }
  }
  await Promise.all(Array.from({ length: DOWNLOADS_AT_ONCE }, download))

  onProgress?.({ step: 'zip', done: 1, total: 1 })
  addText('README.txt', [
    'CamperFlow data export',
    `Company: ${companyId}`,
    `Created: ${new Date().toISOString()}`,
    '',
    'records/  one JSON file per table with all of your company\'s rows (empty tables are left out).',
    'files/    your files, by storage area (logos, checklist photos, ID documents, contracts, legal',
    '          documents, extra photos, guest report photos, vehicle photos).',
    '',
    `Records: ${Object.entries(counts).filter(([, n]) => n > 0).map(([t, n]) => `${t} ${n}`).join(', ') || 'none'}`,
    `Files: ${opts.includeFiles === false ? `left out (${files.length} found)` : fileCount}`,
    '',
    `Not included (no business data): ${INTERNAL_TABLES.join(', ')}.`,
    'Invoices for your CamperFlow subscription are in Stripe and are not part of this export.',
    ...(notes.length ? ['', 'Notes:', ...notes.map((n) => `- ${n}`)] : []),
  ].join('\n'))
  zip.end()
  if (zipError) throw zipError
  return new Blob(chunks as BlobPart[], { type: 'application/zip' })
}
