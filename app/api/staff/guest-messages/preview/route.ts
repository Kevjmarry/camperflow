import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isGuestMessageKey, isGuestMessageLocale } from '@/lib/guestMessages/catalog'
import { buildGuestMessagePreview } from '@/lib/guestMessages/preview'

// Guest messages page (2026-12-21): one message as the guest gets it, for the caller's own
// company. Any staff member may look; nothing is sent or stored.
export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('staff_profiles').select('company_id').eq('auth_user_id', user.id).maybeSingle()
  if (!profile?.company_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 })

  const url = new URL(request.url)
  const key = url.searchParams.get('key')
  const locale = url.searchParams.get('locale')
  if (!isGuestMessageKey(key) || !isGuestMessageLocale(locale)) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })

  try {
    const preview = await buildGuestMessagePreview(supabase, profile.company_id as string, key, locale, url.origin)
    return NextResponse.json(preview, { headers: { 'Cache-Control': 'no-store' } })
  } catch (e) {
    console.error('[guest-messages/preview]', key, locale, e instanceof Error ? e.message : e)
    return NextResponse.json({ error: 'preview_failed' }, { status: 500 })
  }
}
