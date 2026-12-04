import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { pushConfigured, sendToDevice, testMessage } from '@/lib/notifications/sendPush'

// Push notifications PR 1: "Send test notification" — a push to the signed-in person's own
// devices. Reads the devices under RLS (own rows only), scoped by company_id.

export const runtime = 'nodejs'

export async function POST() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('profile_id, company_id')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  if (!profile?.company_id) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  if (!pushConfigured()) return NextResponse.json({ error: 'not_configured' }, { status: 503 })

  const { data: devices, error } = await supabase
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth, locale')
    .eq('company_id', profile.company_id)
    .eq('profile_id', profile.profile_id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!devices || devices.length === 0) return NextResponse.json({ error: 'no_devices' }, { status: 400 })

  let sent = 0
  for (const d of devices) {
    const res = await sendToDevice(d, await testMessage(d.locale))
    if (res.result === 'sent') sent++
    if (res.result === 'gone') {
      await supabase.from('push_subscriptions').delete().eq('id', d.id).eq('company_id', profile.company_id)
    }
  }
  return NextResponse.json({ ok: sent > 0, sent, devices: devices.length })
}
