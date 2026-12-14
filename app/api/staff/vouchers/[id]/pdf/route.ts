import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { loadVoucherCompany, toVoucher, voucherPdf } from '@/lib/vouchers/server'

// Gift vouchers V1 (migration 181): the voucher PDF, to print and post or to send by hand.
// Staff of the voucher's company only (RLS); active vouchers only (they have an expiry date).

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: company } = await supabase.rpc('current_staff_company_id')
  const { data: row } = await supabase.from('vouchers').select('*').eq('id', id).eq('company_id', company as string).maybeSingle()
  if (!row) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const v = toVoucher(row as Record<string, unknown>)
  if (v.status !== 'active') return NextResponse.json({ error: 'not_active' }, { status: 409 })
  const pdf = await voucherPdf(v, await loadVoucherCompany(supabase, v.company_id))
  return new NextResponse(Buffer.from(pdf), {
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Disposition': `inline; filename="voucher-${v.number}.pdf"`,
      'Cache-Control': 'private, no-store',
    },
  })
}
