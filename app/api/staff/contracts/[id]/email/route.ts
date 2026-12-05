import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { sendSignedContract } from '@/lib/contracts/delivery'
import { isUuid, loadContract } from '@/lib/contracts/signing'

// Digital contracts, PR C3: sends a signed contract (tablet or paper) to the renter again.
// Staff session only (RLS, own company).

export const runtime = 'nodejs'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const contract = await loadContract(supabase, id)
  if (!contract) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (contract.status !== 'signed') return NextResponse.json({ error: 'not_signed' }, { status: 409 })

  const mail = await sendSignedContract(supabase, id)
  if (!mail.to) return NextResponse.json({ error: 'no_email' }, { status: 409 })
  return NextResponse.json({ ok: true, emailed: mail.emailed, to: mail.to })
}
