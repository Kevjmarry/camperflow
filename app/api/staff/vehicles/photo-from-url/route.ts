import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { fetchPublic } from '@/lib/onboarding/fetchPage'

// "Set up from your website": copies a van's photo from the company's own website into
// CamperFlow (vehicle-photos bucket, the van's folder) and makes it the van's photo, so it keeps
// working if the site changes. Managers and admins only; the van must belong to their company and
// the upload uses their own session (storage rule: own company's van folders). The photo is
// fetched by fetchPublic (public addresses only, 10 s, 5 MB, JPEG / PNG / WebP only).
// Body: { vehicleId, url }. Answer: { photo_url } or { error }.

export const runtime = 'nodejs'
export const maxDuration = 30

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }

export async function POST(request: NextRequest) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: profile } = await supabase.from('staff_profiles')
    .select('company_id, role, can_manage, active').eq('auth_user_id', user.id).maybeSingle()
  if (!profile || profile.active === false || (profile.role !== 'admin' && !profile.can_manage)) {
    return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  }

  const body = (await request.json().catch(() => null)) as { vehicleId?: unknown; url?: unknown } | null
  const vehicleId = typeof body?.vehicleId === 'string' && UUID_RE.test(body.vehicleId) ? body.vehicleId : null
  if (!vehicleId || typeof body?.url !== 'string' || body.url.length > 1000) return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  const { data: van } = await supabase.from('vehicles').select('id')
    .eq('id', vehicleId).eq('company_id', profile.company_id as string).maybeSingle()
  if (!van) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const img = await fetchPublic(body.url, 'image', 5 * 1024 * 1024)
  if ('error' in img) return NextResponse.json({ error: img.error }, { status: img.error === 'bad_url' || img.error === 'blocked_url' ? 400 : 422 })
  const mime = Object.keys(EXT).find((m) => img.type.includes(m))
  if (!mime || img.body.length < 1000) return NextResponse.json({ error: 'not_image' }, { status: 422 })

  const path = `${vehicleId}/${Date.now()}-website.${EXT[mime]}`
  const { error: upErr } = await supabase.storage.from('vehicle-photos').upload(path, img.body, { contentType: mime, upsert: false })
  if (upErr) return NextResponse.json({ error: 'upload_failed' }, { status: 500 })
  const { data: { publicUrl } } = supabase.storage.from('vehicle-photos').getPublicUrl(path)
  const { error } = await supabase.from('vehicles').update({ photo_url: publicUrl })
    .eq('id', vehicleId).eq('company_id', profile.company_id as string)
  if (error) return NextResponse.json({ error: 'failed' }, { status: 500 })
  return NextResponse.json({ photo_url: publicUrl })
}
