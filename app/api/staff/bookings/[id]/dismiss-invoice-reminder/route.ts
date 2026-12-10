import { createClient } from '@/lib/supabase/server'
import { NextRequest, NextResponse } from 'next/server'

export async function POST(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id: bookingId } = await params
  const supabase = await createClient()

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .single()
  if (!profile) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

  // Migration 149: the database sets only this key (and only in the caller's company),
  // so a checklist saving at the same moment is never overwritten.
  const { data: updated, error: updateErr } = await supabase.rpc('patch_booking_staff_meta', {
    p_booking_id: bookingId,
    p_key: 'invoice_reminder_dismissed_at',
    p_value: new Date().toISOString(),
  })

  if (!updateErr && !updated) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  if (updateErr) return NextResponse.json({ error: updateErr.message }, { status: 500 })

  return NextResponse.json({ ok: true })
}
