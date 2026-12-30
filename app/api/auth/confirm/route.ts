import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { getLocale } from '@/lib/locale'

// The link in the sign-up confirmation e-mail lands here (Kevin 2026-12-28: opened while signed in
// as another company, it showed that company's Team page and no confirmation). The new account is
// confirmed, its session is dropped on this device only, and the login page says what happened:
// ?confirmed=1, or ?confirm=failed when the link was used already, expired or broken. The login
// page then stays open even when another account is still signed in here (see proxy.ts).
export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url)
  const code = searchParams.get('code')
  const tokenHash = searchParams.get('token_hash')
  const type = searchParams.get('type')
  const locale = await getLocale()

  let ok = false
  if (!searchParams.get('error') && (code || tokenHash)) {
    const supabase = await createClient()
    const { error } = code
      ? await supabase.auth.exchangeCodeForSession(code)
      : await supabase.auth.verifyOtp({ token_hash: tokenHash!, type: (type === 'email' ? 'email' : 'signup') })
    ok = !error
    // The confirmed account signs in itself on the login page; only this device's session goes.
    if (ok) await supabase.auth.signOut({ scope: 'local' })
  }

  const target = new URL(`/${locale}/staff/login`, origin)
  target.searchParams.set(ok ? 'confirmed' : 'confirm', ok ? '1' : 'failed')
  return NextResponse.redirect(target)
}
