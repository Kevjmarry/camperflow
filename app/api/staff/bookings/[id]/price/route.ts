import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isUuid } from '@/lib/contracts/signing'
import { loadEarnings } from '@/lib/finance/bookingTotal'

// Speed (Kevin 2026-12-25): the booking page's agreed price card asks here once instead of reading
// the whole price list, the vans and the booking from the browser (~10 calls). Same rule as before:
// loadEarnings for this one booking. Runs under the staff member's session (RLS), scoped to their company.

export const runtime = 'nodejs'

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const id = (await params).id
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: me } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
  if (!me?.company_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const e = await loadEarnings(supabase, me.company_id as string, '', '', id)
  if (!e.rows.length) {
    // Unknown id, or another company's booking: 404 (not an empty 200).
    const { data: b } = await supabase.from('bookings').select('id').eq('id', id).eq('company_id', me.company_id).maybeSingle()
    if (!b) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  }
  return NextResponse.json({ currency: e.currency, row: e.rows[0] ?? null }, { headers: { 'Cache-Control': 'no-store' } })
}
