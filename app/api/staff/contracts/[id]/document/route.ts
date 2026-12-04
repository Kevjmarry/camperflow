import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid, loadContract, parseValues, renderPresign, sha256 } from '@/lib/contracts/signing'

// Digital contracts (migration 109): the contract as the renter sees it on the tablet before
// signing. Returns the PDF and its SHA-256 (header X-Document-Sha256); signing later re-creates the
// same PDF from the same values and must match this hash. Logs a 'viewed' event. Draft only.

export const runtime = 'nodejs'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const input = (await request.json().catch(() => null)) as { values?: unknown } | null
  const values = parseValues(input?.values)
  if (!values) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  const contract = await loadContract(supabase, id)
  if (!contract) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (contract.status !== 'draft') return NextResponse.json({ error: 'not_draft' }, { status: 409 })

  let pdf: Uint8Array
  try {
    pdf = await renderPresign(contract, values)
  } catch (e) {
    console.error('[contract document] render failed', e)
    return NextResponse.json({ error: 'render_failed' }, { status: 500 })
  }
  const hash = sha256(pdf)
  await supabase.rpc('log_contract_event', { p_contract_id: id, p_event: 'viewed', p_detail: { presign_sha256: hash } })

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
      'X-Document-Sha256': hash,
    },
  })
}
