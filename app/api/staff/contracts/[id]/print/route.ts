import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid, loadContract, parseValues, renderPresign, sha256 } from '@/lib/contracts/signing'

// Digital contracts, PR C3 (migration 118): prints a draft for paper signing. The paper contract
// is the digital one: the same PDF as on the tablet, with empty signature lines. Saves the checked
// values on the draft (paper signing later re-creates this exact PDF from them) and logs 'printed'
// with the PDF's SHA-256 (header X-Document-Sha256). Staff session only (RLS, own company).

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
    console.error('[contract print] render failed', e)
    return NextResponse.json({ error: 'render_failed' }, { status: 500 })
  }
  const hash = sha256(pdf)

  const { data: saved } = await supabase.rpc('save_contract_draft', { p_contract_id: id, p_values: values })
  if (!saved?.ok) return NextResponse.json({ error: (saved?.error as string) ?? 'save_failed' }, { status: 409 })
  const { data: logged } = await supabase.rpc('log_contract_event', { p_contract_id: id, p_event: 'printed', p_detail: { presign_sha256: hash } })
  if (!logged?.ok) return NextResponse.json({ error: 'save_failed' }, { status: 500 })

  return new NextResponse(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Cache-Control': 'no-store',
      'X-Document-Sha256': hash,
    },
  })
}
