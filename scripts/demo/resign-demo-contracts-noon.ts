// Re-renders the Alpine demo's two signed contracts with the story's 12:00 pick-up and return
// (demo audit, Kevin 2026-12-27; the first signing used 10:00 / 17:00). Same contracts, same ids,
// same signatures and scan: only the contract values, the PDFs, the staff name (read from the
// staff profile) and the times change (signed at 12:00 Bratislava on the pickup day). Safe to run
// again: times are set to 12:00 of the signing day, not moved. New PDFs go to new paths (storage is insert-only);
// lib/demo/alpine-contracts-data.ts is rewritten so "Reset demo data" restores the new versions.
// Writes no database rows. Staff login from .env.local / .env.e2e.local (anon key + password,
// no service-role key); refuses any company but the Alpine demo.
import fs from 'fs'
import path from 'path'
import { createHash } from 'crypto'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { renderPresign, contractFooter, type SigningContract } from '../../lib/contracts/signing'
import { renderContractPdf } from '../../lib/contracts/renderPdf'
import { auditPage } from '../../lib/contracts/audit'
import type { ContractValues } from '../../lib/contracts/fields'
import { storyContracts, storyContractSignatures, storyContractEvents, storyContractPaperScans } from '../../lib/demo/alpine-contracts-data'

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2'
const root = process.cwd()
const OUT = path.join(root, 'lib', 'demo', 'alpine-contracts-data.ts')
// Second drivers in the demo story (lib/demo/story.ts): Thomas travels with Julia.
const DRIVER2: Record<string, string> = { '1fd6155e-f621-4e73-a642-381a2d4da734': 'Julia Wagner' }
const BOOKING_NUMBER: Record<string, string> = {
  '1fd6155e-f621-4e73-a642-381a2d4da734': 'BK-20260531-9KN6',
  '46d490f1-111d-4bc7-91b9-d4751b24bb36': 'BK-20260531-EZVH',
}
type Row = Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

function loadEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const f of ['.env.local', '.env.e2e.local']) {
    const p = path.join(root, f)
    if (!fs.existsSync(p)) continue
    for (const l of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
      if (m) env[m[1]] = m[2].replace(/^"|"$/g, '')
    }
  }
  return env
}

async function upload(db: SupabaseClient, p: string, bytes: Uint8Array, type: string) {
  const { error } = await db.storage.from('booking-documents').upload(p, bytes, { contentType: type, upsert: false })
  if (error) throw new Error(`upload ${p}: ${error.message}`)
}

async function download(db: SupabaseClient, p: string): Promise<Uint8Array> {
  const { data, error } = await db.storage.from('booking-documents').download(p)
  if (error || !data) throw new Error(`download ${p}: ${error?.message}`)
  return new Uint8Array(await data.arrayBuffer())
}

/** Every *_at time moved by the contract's shift (so it is signed at 12:00 Bratislava, 10:00 UTC in summer). */
const shiftOf = new Map<string, number>()
for (const c of storyContracts as Row[]) {
  const signed = new Date(String(c.signed_at)).getTime()
  shiftOf.set(String(c.id), new Date(`${String(c.signed_at).slice(0, 10)}T10:00:00.000Z`).getTime() - signed)
}
function shiftTimes(r: Row, contractId: string): Row {
  const out: Row = { ...r }
  const ms = shiftOf.get(contractId) ?? 0
  for (const k of Object.keys(out)) {
    if (/(^|_)at$/.test(k) && typeof out[k] === 'string') out[k] = new Date(new Date(out[k]).getTime() + ms).toISOString()
  }
  return out
}

async function main() {
  const env = loadEnv()
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
  const { data: auth, error: authErr } = await db.auth.signInWithPassword({ email: env.E2E_STAFF_EMAIL, password: env.E2E_STAFF_PASSWORD })
  if (authErr) throw authErr
  const { data: me } = await db.from('staff_profiles').select('company_id').eq('auth_user_id', auth.user!.id).single()
  if (me?.company_id !== ALPINE) throw new Error('refusing: the login is not in the Alpine demo company')

  const contracts: Row[] = []
  // Staff signers carry the staff profile's current name.
  const staffIds = [...new Set(storyContractSignatures.map((s) => (s as Row).staff_profile_id).filter(Boolean))]
  const { data: staffRows } = await db.from('staff_profiles').select('profile_id, name').eq('company_id', ALPINE).in('profile_id', staffIds)
  const staffName = new Map((staffRows ?? []).map((s) => [s.profile_id as string, s.name as string]))
  let signatures: Row[] = storyContractSignatures.map((s0) => {
    const s = shiftTimes(s0 as Row, (s0 as Row).contract_id)
    return s.staff_profile_id && staffName.get(s.staff_profile_id) ? { ...s, signer_name: staffName.get(s.staff_profile_id) } : s
  })
  let events: Row[] = storyContractEvents.map((e) => shiftTimes(e as Row, (e as Row).contract_id))
  const scans: Row[] = storyContractPaperScans.map((s) => shiftTimes(s as Row, (s as Row).contract_id))

  for (const c0 of storyContracts as Row[]) {
    const c = shiftTimes(c0, c0.id)
    const { data: doc, error } = await db.from('legal_documents').select('title, version, template_body')
      .eq('id', c.legal_document_id).eq('company_id', ALPINE).single()
    if (error || !doc?.template_body) throw new Error(`template ${c.legal_document_id}: ${error?.message}`)
    // Values as on the signing day: 12:00 times, the staff member's current name, the signing date and
    // place, drivers as in the demo story, terms in force before the trip.
    const day = String(c.signed_at).slice(0, 10)
    const usDate = `${day.slice(5, 7)}/${day.slice(8, 10)}/${day.slice(0, 4)}`
    const staffSigner = signatures.find((s) => s.contract_id === c.id && s.signer_role === 'staff')
    const renter = String((c.field_values as Row)['renter.full_name'] ?? '')
    const values: ContractValues = {
      ...(c.field_values as ContractValues),
      'rental.pickup_time': '12:00', 'rental.return_time': '12:00',
      'staff.name': staffSigner?.signer_name ?? (c.field_values as Row)['staff.name'],
      'sign.date': usDate, 'sign.place': 'Žilina', 'terms.effective_date': '03/01/2026',
      'driver1.name': renter, 'driver2.name': DRIVER2[c.booking_id] ?? '—',
    }
    const sc: SigningContract = {
      id: c.id, companyId: ALPINE, bookingId: c.booking_id, bookingNumber: BOOKING_NUMBER[c.booking_id],
      status: 'signed', variant: c.variant, locale: c.locale, createdAt: new Date(c.created_at),
      templateBody: doc.template_body, templateTitle: doc.title, templateVersion: doc.version,
    } as SigningContract
    const presignPdf = await renderPresign(sc, values)
    const presign = sha256(presignPdf)
    const signedAt = new Date(c.signed_at)
    const prefix = `${ALPINE}/${c.booking_id}/contracts/${c.id}/`
    const mine = signatures.filter((s) => s.contract_id === c.id)
    const method = mine.find((s) => s.signer_role === 'guest')?.method

    let pdf: Uint8Array
    let pdfPath: string
    if (method === 'tablet') {
      const guest = mine.find((s) => s.signer_role === 'guest')!
      const staff = mine.find((s) => s.signer_role === 'staff')!
      const [guestPng, staffPng] = await Promise.all([download(db, guest.image_path), download(db, staff.image_path)])
      pdf = await renderContractPdf({
        body: sc.templateBody, values, footer: contractFooter(sc),
        signatures: { renter: guestPng, staff: staffPng }, fixedDate: signedAt,
        audit: auditPage({
          locale: 'en', timeZone: 'Europe/Bratislava', contractId: sc.id, bookingNumber: sc.bookingNumber,
          templateTitle: sc.templateTitle, templateVersion: sc.templateVersion,
          termsVersion: typeof values['terms.version'] === 'string' ? values['terms.version'] : null,
          renterName: guest.signer_name, idDocumentType: guest.id_document_type, idDocumentLast4: guest.id_document_last4,
          staffName: staff.signer_name, consentText: guest.consent_text,
          signedAt, ip: guest.ip, userAgent: guest.user_agent, presignSha256: presign,
        }),
      })
      pdfPath = `${prefix}contract-${signedAt.getTime()}`
      signatures = signatures.map((s) => s.contract_id === c.id ? { ...s, presign_sha256: s.signer_role === 'guest' ? presign : s.presign_sha256 } : s)
    } else {
      pdf = presignPdf // paper: the printed page is the signed contract
      pdfPath = `${prefix}contract-paper-${signedAt.getTime()}`
    }
    const hash = sha256(pdf)
    // The content hash in the name: a re-run with the same content finds its file already there.
    pdfPath = `${pdfPath}-${hash.slice(0, 8)}.pdf`
    await upload(db, pdfPath, pdf, 'application/pdf').catch((e: Error) => { if (!/exists|duplicate/i.test(e.message)) throw e })
    events = events.map((e) => {
      if (e.contract_id !== c.id) return e
      const d = { ...(e.detail ?? {}) }
      if ('presign_sha256' in d) d.presign_sha256 = method === 'tablet' ? presign : hash
      if ('pdf_sha256' in d) d.pdf_sha256 = hash
      return { ...e, detail: d }
    })
    contracts.push({ ...c, field_values: values, pdf_path: pdfPath, pdf_sha256: hash })
    console.log(`${sc.bookingNumber} (${method}): ${pdfPath}`)
  }

  const header = `// Generated by scripts/demo/sign-demo-contracts.ts, re-rendered with 12:00 pick-up and return by
// scripts/demo/resign-demo-contracts-noon.ts: the Alpine demo's signed contracts (Thomas on the
// tablet, Matteo on paper). The files they point to are in the booking-documents bucket.
/* eslint-disable */
`
  const body = Object.entries({ storyContracts: contracts, storyContractSignatures: signatures, storyContractEvents: events, storyContractPaperScans: scans })
    .map(([name, rows]) => `export const ${name}: Record<string, unknown>[] = ${JSON.stringify(rows, null, 2)}\n`).join('\n')
  fs.writeFileSync(OUT, header + '\n' + body, 'utf8')
  console.log(`saved ${contracts.length} contracts, ${signatures.length} signatures, ${events.length} events, ${scans.length} scans`)
}

main().catch((e) => { console.error(e); process.exit(1) })
