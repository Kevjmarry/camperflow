import { NextRequest, NextResponse } from 'next/server'
import { looksLikePostcode, parsePhoton } from '@/lib/address/lookup'
import { overLimit, visitorKey } from '@/lib/address/limit'

// Guest address (migration 218): address suggestions for the booking forms, from Photon
// (OpenStreetMap; free, no key). Only the typed text goes out; no guest or company data.
// GET ?q=821 07 Vlčie&cc=SK  →  { hits: AddressHit[] }

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').trim().slice(0, 120)
  const cc = (request.nextUrl.searchParams.get('cc') ?? '').trim().toUpperCase()
  if (q.length < 3) return NextResponse.json({ hits: [] })
  if (overLimit(`addr:${visitorKey(request.headers)}`, 60)) return NextResponse.json({ hits: [], error: 'rate_limited' }, { status: 429 })
  try {
    const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8`
    const res = await fetch(url, {
      headers: { 'User-Agent': 'CamperFlow/1.0 (+https://camperflow.io)' },
      signal: AbortSignal.timeout(5000),
      next: { revalidate: 86400 },
    })
    if (!res.ok) return NextResponse.json({ hits: [] })
    const hits = parsePhoton(await res.json(), /^[A-Z]{2}$/.test(cc) ? cc : '', looksLikePostcode(q)).slice(0, 6)
    return NextResponse.json({ hits }, { headers: { 'Cache-Control': 'public, max-age=3600' } })
  } catch {
    return NextResponse.json({ hits: [] })
  }
}
