import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { downloadEvidence, isIdDocumentPath } from '@/lib/storage/evidence'

// Phase 0 (migration 104): shows an ID document photo to staff of the same company.
// Runs with the staff member's own session; storage policies only allow their company's
// folder. No service-role key.

const PATH_RE = /^[0-9a-f-]{36}\/[^/]+\/[a-z_]+\/id\/[A-Za-z0-9_.-]+$/

export async function GET(request: NextRequest) {
  const path = request.nextUrl.searchParams.get('path') ?? ''
  if (!PATH_RE.test(path) || !isIdDocumentPath(path)) return new NextResponse('Not found', { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return new NextResponse('Unauthorized', { status: 401 })

  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('company_id')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  if (!profile?.company_id || !path.startsWith(`${profile.company_id}/`)) {
    return new NextResponse('Not found', { status: 404 })
  }

  const bytes = await downloadEvidence(supabase, path)
  if (!bytes) return new NextResponse('Not found', { status: 404 })

  return new NextResponse(Buffer.from(bytes), {
    status: 200,
    headers: {
      'Content-Type': 'image/jpeg',
      'Cache-Control': 'private, max-age=300',
      'X-Robots-Tag': 'noindex',
    },
  })
}
