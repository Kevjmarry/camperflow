import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { sendSignedContract } from '@/lib/contracts/delivery'
import { clientInfo, isUuid, loadContract, parseValues, renderPresign, sha256 } from '@/lib/contracts/signing'

// Digital contracts, PR C3 (migration 118): records a contract signed on paper.
// The photographed signed pages are uploaded by the browser straight to private storage
// (insert-only, {company}/{booking}/contracts/{id}/). This route re-creates the printed PDF from
// the values saved when it was printed, stores it, and sign_contract_paper() checks that it is the
// PDF printed last (same SHA-256) before marking the contract signed. Then e-mails the renter a
// copy (the PDF and the signed pages). Staff session only (RLS, own company); no service-role key.

export const runtime = 'nodejs'

const str = (v: unknown, max: number) => (typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= max ? v.trim() : null)

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const input = ((await request.json().catch(() => null)) ?? {}) as { guestName?: unknown; staffName?: unknown; scanPaths?: unknown }
  const guestName = str(input.guestName, 200)
  const staffName = str(input.staffName, 200)
  const scanPaths = Array.isArray(input.scanPaths) && input.scanPaths.length >= 1 && input.scanPaths.length <= 10
    && input.scanPaths.every((p) => typeof p === 'string' && p.length <= 500) ? (input.scanPaths as string[]) : null
  if (!guestName || !staffName || !scanPaths) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  const contract = await loadContract(supabase, id)
  if (!contract) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (contract.status !== 'draft') return NextResponse.json({ error: 'not_draft' }, { status: 409 })
  const { data: row } = await supabase.from('contracts').select('field_values').eq('id', id).eq('company_id', contract.companyId).maybeSingle()
  const values = parseValues(row?.field_values)
  if (!values) return NextResponse.json({ error: 'not_printed' }, { status: 409 })

  // The printed PDF, re-created from the saved values (same bytes as printed).
  const pdf = await renderPresign(contract, values)
  const pdfSha256 = sha256(pdf)
  const path = `${contract.companyId}/${contract.bookingId}/contracts/${contract.id}/contract-paper-${Date.now()}.pdf`
  const up = await supabase.storage.from('booking-documents').upload(path, pdf, { contentType: 'application/pdf', upsert: false })
  if (up.error) {
    console.error('[contract paper] upload failed', up.error.message)
    return NextResponse.json({ error: 'upload_failed' }, { status: 500 })
  }

  const { ip, userAgent } = clientInfo(request.headers)
  const { data: signed, error } = await supabase.rpc('sign_contract_paper', {
    p_contract_id: contract.id,
    p_guest_name: guestName,
    p_staff_name: staffName,
    p_pdf_path: path,
    p_pdf_sha256: pdfSha256,
    p_scan_paths: scanPaths,
    p_ip: ip,
    p_user_agent: userAgent,
  })
  if (error || !signed?.ok) {
    const code = (signed?.error as string | undefined) ?? 'sign_failed'
    const conflict = ['not_draft', 'not_printed', 'document_changed'].includes(code)
    return NextResponse.json({ error: code }, { status: conflict ? 409 : 400 })
  }

  const mail = await sendSignedContract(supabase, contract.id, { automatic: true })
  return NextResponse.json({ ok: true, pdfSha256, emailed: mail.emailed, to: mail.to })
}
