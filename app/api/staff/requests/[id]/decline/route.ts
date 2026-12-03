import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { sendAnswerEmail } from '@/lib/booking/answerEmail'

// Booking system PR 6: staff decline a booking request. Runs as the logged-in staff user, so
// RLS (migration 097) allows it only for admins / can_manage in their own company. Declining
// frees the dates; the guest gets a polite email with the optional reason.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { reason?: unknown }
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 2000) : ''

  const { data: canManage } = await supabase.rpc('current_staff_can_manage')
  if (canManage !== true) return NextResponse.json({ error: 'no_permission' }, { status: 403 })

  const { data, error } = await supabase
    .from('booking_requests')
    .update({
      status: 'declined',
      staff_note: reason || null,
      decided_at: new Date().toISOString(),
      decided_by: user.id,
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
  if (error) {
    console.error('[requests/decline] failed', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
  if (!data?.length) return NextResponse.json({ error: 'not_pending' }, { status: 409 })

  const emailed = await sendAnswerEmail(supabase, id, 'declined')
  return NextResponse.json({ ok: true, emailed })
}
