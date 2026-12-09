// Signs the Alpine demo's two contracts once, through the app's own steps, and saves the resulting
// rows as static demo data (lib/demo/alpine-contracts-data.ts) so "Reset demo data" restores them:
//   Thomas Wagner (9KN6): signed on the tablet at pickup (both signatures, ID check, consent).
//   Matteo Rossi (EZVH):  printed, signed on paper, the signed page photographed.
// The contract values come from the live app (POST /api/staff/bookings/{id}/contract), so they are
// exactly what staff would see. The signed PDF's evidence page and the stored times use the pickup
// time (the demo is dated 31 May 2026). Storage files are insert-only, so they stay for good.
//
// Staff login from .env.local / .env.e2e.local (anon key + password, no service-role key); refuses
// any company but the Alpine demo. Run when no CI run is using Alpine:
//   npx tsc scripts/demo/sign-demo-contracts.ts --outDir node_modules/.cache/demo-build --module commonjs \
//     --target es2020 --esModuleInterop --skipLibCheck && node node_modules/.cache/demo-build/scripts/demo/sign-demo-contracts.js
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { createServerClient } from '@supabase/ssr'
import { loadContract, renderPresign, contractFooter, sha256 } from '../../lib/contracts/signing'
import { renderContractPdf } from '../../lib/contracts/renderPdf'
import { auditPage } from '../../lib/contracts/audit'
import { guestText } from '../../lib/contracts/tabletText'
import type { ContractValues } from '../../lib/contracts/fields'

const ALPINE = 'aa8c5a35-8c06-4dee-8c13-7b3523f549d2'
const root = process.cwd()
const OUT = path.join(root, 'lib', 'demo', 'alpine-contracts-data.ts')
const IP = '192.0.2.24' // documentation range: no real address
const TABLET_UA = 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1'
const DESK_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36'

type Row = Record<string, unknown>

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

/** A neutral hand-drawn-looking signature. */
function signaturePng(seed: number): Promise<Buffer> {
  const pts: string[] = []
  let x = 30
  for (let i = 0; i < 9; i++) {
    const y = 90 + Math.sin(i * 1.7 + seed) * 38
    const c = 60 + Math.cos(i * 2.3 + seed) * 50
    pts.push(`Q ${x + 25} ${c}, ${x + 50} ${y}`)
    x += 50
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="520" height="180">
    <rect width="520" height="180" fill="#fff"/>
    <path d="M 30 100 ${pts.join(' ')} M 60 130 L ${x - 40} ${120 + seed * 3}" fill="none" stroke="#1b2a4a" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`
  return sharp(Buffer.from(svg)).png().toBuffer()
}

/** A photographed signed paper page (neutral sample). */
function scanJpg(booking: string, renter: string): Promise<Buffer> {
  const lines = Array.from({ length: 22 }, (_, i) =>
    `<rect x="110" y="${330 + i * 42}" width="${780 - ((i * 137) % 260)}" height="12" rx="6" fill="#c8ccd2"/>`).join('')
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1240" height="1650">
    <rect width="1240" height="1650" fill="#8a8f96"/>
    <g transform="rotate(-1.5 620 825)">
      <rect x="70" y="60" width="1100" height="1530" fill="#fbfaf6"/>
      <text x="110" y="170" font-family="Arial, Helvetica, sans-serif" font-size="44" font-weight="700" fill="#222">CAMPER VAN RENTAL CONTRACT</text>
      <text x="110" y="230" font-family="Arial, Helvetica, sans-serif" font-size="30" fill="#444">Booking ${booking} · Alpine Campers</text>
      ${lines}
      <text x="110" y="1340" font-family="Arial, Helvetica, sans-serif" font-size="26" fill="#444">Lessor</text>
      <text x="640" y="1340" font-family="Arial, Helvetica, sans-serif" font-size="26" fill="#444">Renter: ${renter}</text>
      <line x1="110" y1="1460" x2="520" y2="1460" stroke="#333" stroke-width="2"/>
      <line x1="640" y1="1460" x2="1080" y2="1460" stroke="#333" stroke-width="2"/>
      <path d="M 130 1440 q 40 -70 80 0 t 80 0 t 70 -20 M 150 1455 l 180 -10" fill="none" stroke="#1d3d8f" stroke-width="5"/>
      <path d="M 660 1445 q 30 -80 70 -5 t 90 -10 t 60 10 q 20 -40 50 0" fill="none" stroke="#1d3d8f" stroke-width="5"/>
      <text x="620" y="1560" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-size="24" fill="#888">Sample scan for the CamperFlow demo</text>
    </g>
  </svg>`
  return sharp(Buffer.from(svg)).jpeg({ quality: 80 }).toBuffer()
}

async function appSession(env: Record<string, string>): Promise<string> {
  const jar = new Map<string, string>()
  const ssr = createServerClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach((c) => jar.set(c.name, c.value)),
    },
  })
  const { error } = await ssr.auth.signInWithPassword({ email: env.E2E_STAFF_EMAIL, password: env.E2E_STAFF_PASSWORD })
  if (error) throw error
  return [...jar].map(([n, v]) => `${n}=${v}`).join('; ')
}

async function startContract(env: Record<string, string>, cookie: string, bookingId: string): Promise<{ contractId: string; values: ContractValues }> {
  const app = (process.env.DEMO_APP_URL || 'https://app.camperflow.io').replace(/\/$/, '')
  const res = await fetch(`${app}/api/staff/bookings/${bookingId}/contract`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ locale: 'en' }),
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`start contract ${bookingId}: ${res.status} ${JSON.stringify(body)}`)
  return { contractId: body.contractId, values: body.values }
}

async function upload(db: SupabaseClient, p: string, bytes: Uint8Array, type: string) {
  const { error } = await db.storage.from('booking-documents').upload(p, bytes, { contentType: type, upsert: false })
  if (error) throw new Error(`upload ${p}: ${error.message}`)
}

async function rpcOk(db: SupabaseClient, fn: string, args: Row) {
  const { data, error } = await db.rpc(fn, args)
  if (error || (data && typeof data === 'object' && (data as Row).ok === false)) throw new Error(`${fn}: ${error?.message ?? JSON.stringify(data)}`)
  return data
}

async function main() {
  const env = loadEnv()
  const db = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_ANON_KEY, { auth: { persistSession: false } })
  const { data: auth, error: authErr } = await db.auth.signInWithPassword({ email: env.E2E_STAFF_EMAIL, password: env.E2E_STAFF_PASSWORD })
  if (authErr) throw authErr
  const { data: me } = await db.from('staff_profiles').select('company_id, name').eq('auth_user_id', auth.user!.id).single()
  if (me?.company_id !== ALPINE) throw new Error('refusing: the login is not in the Alpine demo company')
  const staffName = (me.name as string) || 'Alpine Campers'
  const cookie = await appSession(env)

  const { data: bookings } = await db.from('bookings').select('id, booking_number, customer_name, pickup_at')
    .eq('company_id', ALPINE).in('booking_number', ['BK-20260531-9KN6', 'BK-20260531-EZVH'])
  const thomas = bookings!.find((b) => b.booking_number.endsWith('9KN6'))!
  const matteo = bookings!.find((b) => b.booking_number.endsWith('EZVH'))!
  const ids: string[] = []

  // ── Thomas: tablet ──
  {
    const { contractId, values } = await startContract(env, cookie, thomas.id)
    Object.assign(values, {
      'ask.km_pickup': '73140', 'ask.fuel_pickup': 'full tank', 'ask.countries': 'Slovakia, Austria, Italy',
      'ask.paid': true, 'ask.deposit_received': true, 'ask.excess': '€1,000', 'ask.driver_exception': false,
    })
    const contract = (await loadContract(db, contractId))!
    const presign = sha256(await renderPresign(contract, values))
    await rpcOk(db, 'save_contract_draft', { p_contract_id: contractId, p_values: values })
    await rpcOk(db, 'log_contract_event', { p_contract_id: contractId, p_event: 'viewed', p_detail: { presign_sha256: presign } })
    const signedAt = new Date(thomas.pickup_at as string)
    const guestName = thomas.customer_name as string
    const consentText = guestText('en').consent({ title: contract.templateTitle, version: contract.templateVersion, booking: contract.bookingNumber })
    const [guestPng, staffPng] = await Promise.all([signaturePng(1), signaturePng(4)])
    const pdf = await renderContractPdf({
      body: contract.templateBody, values, footer: contractFooter(contract),
      signatures: { renter: guestPng, staff: staffPng }, fixedDate: signedAt,
      audit: auditPage({
        locale: 'en', timeZone: 'Europe/Bratislava', contractId, bookingNumber: contract.bookingNumber,
        templateTitle: contract.templateTitle, templateVersion: contract.templateVersion,
        termsVersion: typeof values['terms.version'] === 'string' ? values['terms.version'] : null,
        renterName: guestName, idDocumentType: 'passport', idDocumentLast4: '4821', staffName, consentText,
        signedAt, ip: IP, userAgent: TABLET_UA, presignSha256: presign,
      }),
    })
    const prefix = `${ALPINE}/${thomas.id}/contracts/${contractId}/`
    const stamp = signedAt.getTime()
    const paths = { guest: `${prefix}renter-signature-${stamp}.png`, staff: `${prefix}staff-signature-${stamp}.png`, pdf: `${prefix}contract-${stamp}.pdf` }
    await upload(db, paths.guest, guestPng, 'image/png')
    await upload(db, paths.staff, staffPng, 'image/png')
    await upload(db, paths.pdf, pdf, 'application/pdf')
    await rpcOk(db, 'sign_contract', {
      p_contract_id: contractId, p_values: values, p_guest_name: guestName, p_staff_name: staffName,
      p_guest_signature_path: paths.guest, p_staff_signature_path: paths.staff, p_pdf_path: paths.pdf,
      p_pdf_sha256: sha256(pdf), p_consent_text: consentText, p_presign_sha256: presign,
      p_id_document_type: 'passport', p_id_document_last4: '4821', p_ip: IP, p_user_agent: TABLET_UA,
    })
    ids.push(contractId)
    console.log('Thomas signed (tablet):', contractId)
  }

  // ── Matteo: paper ──
  {
    const { contractId, values } = await startContract(env, cookie, matteo.id)
    Object.assign(values, {
      'ask.km_pickup': '23000', 'ask.fuel_pickup': 'full tank', 'ask.countries': 'Slovakia, Austria, Slovenia, Italy',
      'ask.paid': true, 'ask.deposit_received': true, 'ask.excess': '€1,000', 'ask.driver_exception': false,
    })
    const contract = (await loadContract(db, contractId))!
    await rpcOk(db, 'save_contract_draft', { p_contract_id: contractId, p_values: values })
    const pdf = await renderPresign(contract, values)
    const hash = sha256(pdf)
    await rpcOk(db, 'log_contract_event', { p_contract_id: contractId, p_event: 'printed', p_detail: { presign_sha256: hash } })
    const stamp = new Date(matteo.pickup_at as string).getTime()
    const prefix = `${ALPINE}/${matteo.id}/contracts/${contractId}/`
    const scanPath = `${prefix}scan-1-${stamp}.jpg`
    const pdfPath = `${prefix}contract-paper-${stamp}.pdf`
    await upload(db, scanPath, await scanJpg(contract.bookingNumber, matteo.customer_name as string), 'image/jpeg')
    await upload(db, pdfPath, pdf, 'application/pdf')
    await rpcOk(db, 'sign_contract_paper', {
      p_contract_id: contractId, p_guest_name: matteo.customer_name, p_staff_name: staffName,
      p_pdf_path: pdfPath, p_pdf_sha256: hash, p_scan_paths: [scanPath], p_ip: IP, p_user_agent: DESK_UA,
    })
    ids.push(contractId)
    console.log('Matteo signed (paper):', contractId)
  }

  // ── Save the rows, with times moved to each pickup (the demo is dated 31 May 2026) ──
  const pick = async (table: string, col: string) => {
    const { data, error } = await db.from(table).select('*').eq('company_id', ALPINE).in(col, ids)
    if (error) throw new Error(`${table}: ${error.message}`)
    return (data ?? []) as Row[]
  }
  const contracts = await pick('contracts', 'id')
  const signatures = await pick('contract_signatures', 'contract_id')
  const events = await pick('contract_events', 'contract_id')
  const scans = await pick('contract_paper_scans', 'contract_id')
  const pickupOf = new Map(contracts.map((c) => {
    const b = c.booking_id === thomas.id ? thomas : matteo
    return [c.id as string, new Date(b.pickup_at as string).getTime()]
  }))
  // Real times keep their order; each contract's span is moved so it ends at the pickup.
  const shift = (rows: Row[], key: (r: Row) => string) => {
    for (const r of rows) {
      const contractId = key(r)
      const all = [...contracts.filter((c) => c.id === contractId).map((c) => c.signed_at as string),
        ...events.filter((e) => e.contract_id === contractId).map((e) => e.at as string)].filter(Boolean)
      const end = Math.max(...all.map((t) => new Date(t).getTime()))
      const delta = pickupOf.get(contractId)! - end
      for (const k of Object.keys(r)) {
        if (/(^|_)at$/.test(k) && typeof r[k] === 'string') r[k] = new Date(new Date(r[k] as string).getTime() + delta).toISOString()
      }
    }
  }
  shift(signatures, (r) => r.contract_id as string)
  shift(scans, (r) => r.contract_id as string)
  shift(events, (r) => r.contract_id as string)
  shift(contracts, (r) => r.id as string)

  const header = `// Generated by scripts/demo/sign-demo-contracts.ts: the Alpine demo's signed contracts
// (Thomas on the tablet, Matteo on paper). The files they point to are in the booking-documents bucket.
/* eslint-disable */
`
  const body = Object.entries({ storyContracts: contracts, storyContractSignatures: signatures, storyContractEvents: events, storyContractPaperScans: scans })
    .map(([name, rows]) => `export const ${name}: Record<string, unknown>[] = ${JSON.stringify(rows, null, 2)}\n`).join('\n')
  fs.writeFileSync(OUT, header + '\n' + body, 'utf8')
  console.log(`saved ${contracts.length} contracts, ${signatures.length} signatures, ${events.length} events, ${scans.length} scans`)
}

main().catch((e) => { console.error(e); process.exit(1) })
