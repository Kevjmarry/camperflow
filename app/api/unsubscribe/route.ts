import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'

// One-click unsubscribe (RFC 8058) for offer emails (migration 143). Mail apps POST here with the
// secret token from the List-Unsubscribe header. No login: the database function works with the
// token alone and changes only that client's opt-out.

export const runtime = 'nodejs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get('t') ?? ''
  if (!UUID_RE.test(token)) return NextResponse.json({ error: 'invalid' }, { status: 400 })
  const supabase = await createClient()
  const { data, error } = await supabase.rpc('unsubscribe_customer_marketing', { p_token: token })
  if (error) return NextResponse.json({ error: 'failed' }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  return NextResponse.json({ unsubscribed: true })
}
