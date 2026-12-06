import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { strToU8 } from 'fflate'
import { LEGAL_BUCKET } from '@/lib/legal/terms'
import { GUEST_REPORT_BUCKET } from '@/lib/guest/reports'

// Evidence package (digital booking flow, Phase 4 D2): the contract records added to the booking's
// evidence ZIP, next to the handover/return photos, plus a fingerprint list (SHA-256) of every
// file. Read with the staff member's own session; every query is scoped by company_id.

const DOCS_BUCKET = 'booking-documents'

type FileMap = Record<string, Uint8Array>

export const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

const json = (v: unknown) => strToU8(`${JSON.stringify(v, null, 2)}\n`)

async function download(supabase: SupabaseClient, bucket: string, path: string | null): Promise<Uint8Array | null> {
  if (!path) return null
  const { data, error } = await supabase.storage.from(bucket).download(path)
  if (error || !data) return null
  return new Uint8Array(await data.arrayBuffer())
}

const fileName = (path: string) => path.split('/').pop() ?? path

export interface ContractCheck { contractId: string; status: string; recorded: string | null; actual: string | null }

/** Adds contracts (PDFs, signatures, paper scans, event log), terms and check-in details. */
export async function addContractRecords(
  supabase: SupabaseClient, companyId: string, bookingId: string, root: string, files: FileMap,
): Promise<ContractCheck[]> {
  const [contracts, renter, drivers, requests] = await Promise.all([
    supabase.from('contracts')
      .select('id, status, variant, locale, legal_document_id, pdf_path, pdf_sha256, signed_at, voided_at, void_reason, created_at')
      .eq('company_id', companyId).eq('booking_id', bookingId).order('created_at'),
    supabase.from('booking_renters').select('*').eq('company_id', companyId).eq('booking_id', bookingId).maybeSingle(),
    supabase.from('booking_drivers').select('*').eq('company_id', companyId).eq('booking_id', bookingId),
    supabase.from('booking_requests').select('id').eq('company_id', companyId).eq('booking_id', bookingId),
  ])

  const checks: ContractCheck[] = []
  const legalIds = new Set<string>()
  const list = (contracts.data ?? []).filter((c) => c.status !== 'draft')

  for (const [i, c] of list.entries()) {
    const dir = `${root}/contract/${i + 1}-${c.status}`
    legalIds.add(c.legal_document_id)
    const pdf = await download(supabase, DOCS_BUCKET, c.pdf_path)
    if (pdf) files[`${dir}/contract.pdf`] = pdf
    checks.push({ contractId: c.id, status: c.status, recorded: c.pdf_sha256, actual: pdf ? sha256Hex(pdf) : null })

    const [sigs, scans, events] = await Promise.all([
      supabase.from('contract_signatures').select('signer_role, signer_name, image_path, ip, user_agent, signed_at')
        .eq('company_id', companyId).eq('contract_id', c.id),
      supabase.from('contract_paper_scans').select('page_no, path, created_at')
        .eq('company_id', companyId).eq('contract_id', c.id).order('page_no'),
      supabase.from('contract_events').select('event, at, ip, user_agent, detail, staff_profile_id')
        .eq('company_id', companyId).eq('contract_id', c.id).order('at'),
    ])
    for (const s of sigs.data ?? []) {
      const img = await download(supabase, DOCS_BUCKET, s.image_path)
      if (img) files[`${dir}/signature-${s.signer_role}-${fileName(s.image_path)}`] = img
    }
    for (const p of scans.data ?? []) {
      const img = await download(supabase, DOCS_BUCKET, p.path)
      if (img) files[`${dir}/paper-page-${p.page_no}-${fileName(p.path)}`] = img
    }
    files[`${dir}/contract-record.json`] = json({
      ...c,
      signatures: (sigs.data ?? []).map(({ image_path: _p, ...rest }) => { void _p; return rest }),
      paper_pages: (scans.data ?? []).map((p) => ({ page_no: p.page_no, uploaded_at: p.created_at })),
      events: events.data ?? [],
    })
  }

  // Terms: the version each contract was made with, and the acceptance from the booking request.
  const requestIds = (requests.data ?? []).map((r) => r.id as string)
  const acceptances = requestIds.length
    ? (await supabase.from('terms_acceptances')
      .select('legal_document_id, document_sha256, guest_name, guest_email, locale, accepted_at, ip, user_agent, emailed_at')
      .eq('company_id', companyId).in('booking_request_id', requestIds)).data ?? []
    : []
  for (const a of acceptances) legalIds.add(a.legal_document_id)
  if (legalIds.size) {
    const { data: docs } = await supabase.from('legal_documents')
      .select('id, locale, version, title, storage_path, sha256, published_at')
      .eq('company_id', companyId).in('id', [...legalIds])
    for (const d of docs ?? []) {
      const pdf = await download(supabase, LEGAL_BUCKET, d.storage_path)
      if (pdf) files[`${root}/terms/terms-${d.locale}-v${d.version}.pdf`] = pdf
    }
    files[`${root}/terms/terms-record.json`] = json({
      documents: (docs ?? []).map(({ storage_path: _p, ...rest }) => { void _p; return rest }),
      acceptances,
    })
  }

  if (renter.data || (drivers.data ?? []).length) {
    files[`${root}/checkin/renter-and-drivers.json`] = json({ renter: renter.data ?? null, drivers: drivers.data ?? [] })
  }
  return checks
}

/** Adds what the guest sent from the trip page (problems, out-of-hours return, lost items and their
 *  own pickup/return vehicle photos): one folder per report with its photos and a report.json. */
export async function addGuestReports(
  supabase: SupabaseClient, companyId: string, bookingId: string, root: string, files: FileMap,
): Promise<void> {
  const { data: reports } = await supabase.from('guest_reports')
    .select('id, kind, status, details, photos, staff_reply, handled_at, created_at')
    .eq('company_id', companyId).eq('booking_id', bookingId).order('created_at')
  for (const [i, r] of (reports ?? []).entries()) {
    const dir = `${root}/guest/${i + 1}-${r.kind}`
    for (const path of (r.photos ?? []) as string[]) {
      const img = await download(supabase, GUEST_REPORT_BUCKET, path)
      if (img) files[`${dir}/${fileName(path)}`] = img
    }
    const { photos, ...record } = r
    files[`${dir}/report.json`] = json({ ...record, photo_files: ((photos ?? []) as string[]).map(fileName) })
  }
}

/** The fingerprint list: one "sha256  path" line per file (sha256sum -c format), with a header. */
export function buildManifest(
  files: FileMap, root: string,
  info: { bookingNumber: string; companyName: string; generatedBy: string; generatedAt: Date; checks: ContractCheck[] },
): Uint8Array {
  const lines = Object.keys(files).sort().map((p) => `${sha256Hex(files[p])}  ${p.slice(root.length + 1)}`)
  const checkLines = info.checks.map((c) => {
    const verdict = !c.recorded || !c.actual ? 'not checked (file missing)' : c.recorded === c.actual ? 'matches' : 'DOES NOT MATCH'
    return `#   contract ${c.contractId} (${c.status}): ${verdict} the fingerprint recorded when it was signed`
  })
  const header = [
    `# Evidence package for booking ${info.bookingNumber} (${info.companyName})`,
    `# Generated ${info.generatedAt.toISOString()} by ${info.generatedBy}`,
    '# Every file below with its SHA-256 fingerprint. To verify, unzip and run in this folder:',
    '#   sha256sum -c MANIFEST-sha256.txt',
    ...(checkLines.length ? ['#', '# Signed contracts:', ...checkLines] : []),
    '',
  ]
  return strToU8(`${[...header, ...lines].join('\n')}\n`)
}
