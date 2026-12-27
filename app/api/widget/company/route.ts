import { NextRequest, NextResponse } from 'next/server'
import { cleanIco, parseAres, parseAresList, parseRpo, parseRpoList, type CompanyHit } from '@/lib/address/lookup'
import { overLimit, visitorKey } from '@/lib/address/limit'

// Guest address (migration 218): company name and registered address from its IČO, for the
// booking forms. Public registers: SK RPO (Statistical Office) and CZ ARES. Only the IČO goes out.
// GET ?ico=31322832&cc=SK  →  { company: CompanyHit } or 404 { error: 'not_found' }
// GET ?q=slovnaft&cc=SK    →  { companies: CompanyHit[] } (2026-12-26: search by name; only the typed name goes out)

async function sk(ico: string): Promise<CompanyHit | null> {
  const res = await fetch(`https://api.statistics.sk/rpo/v1/search?identifier=${ico}`, { signal: AbortSignal.timeout(6000), next: { revalidate: 86400 } })
  return res.ok ? parseRpo(await res.json(), ico) : null
}

async function cz(ico: string): Promise<CompanyHit | null> {
  const res = await fetch(`https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/${ico}`,
    { signal: AbortSignal.timeout(6000), next: { revalidate: 86400 }, headers: { Accept: 'application/json' } })
  return res.ok ? parseAres(await res.json(), ico) : null
}

async function skByName(q: string): Promise<CompanyHit[]> {
  const res = await fetch(`https://api.statistics.sk/rpo/v1/search?fullName=${encodeURIComponent(q)}&onlyActive=true`, { signal: AbortSignal.timeout(6000), next: { revalidate: 86400 } })
  return res.ok ? parseRpoList(await res.json(), q) : []
}

async function czByName(q: string): Promise<CompanyHit[]> {
  const res = await fetch('https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/vyhledat', {
    method: 'POST', signal: AbortSignal.timeout(6000), headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ obchodniJmeno: q, pocet: 8 }),
  })
  return res.ok ? parseAresList(await res.json()) : []
}

export async function GET(request: NextRequest) {
  const q = (request.nextUrl.searchParams.get('q') ?? '').replace(/\s+/g, ' ').trim()
  if (q) {
    const cc = (request.nextUrl.searchParams.get('cc') ?? '').trim().toUpperCase()
    if (q.length < 3 || q.length > 100) return NextResponse.json({ error: 'invalid_query' }, { status: 400 })
    if (overLimit(`coq:${visitorKey(request.headers)}`, 40)) return NextResponse.json({ error: 'rate_limited' }, { status: 429 })
    const [skHits, czHits] = await Promise.all([skByName(q).catch(() => []), czByName(q).catch(() => [])])
    const companies = (cc === 'CZ' ? [...czHits, ...skHits] : [...skHits, ...czHits]).slice(0, 8)
    return NextResponse.json({ companies }, { headers: { 'Cache-Control': 'public, max-age=3600' } })
  }
  const ico = cleanIco(request.nextUrl.searchParams.get('ico') ?? '')
  const cc = (request.nextUrl.searchParams.get('cc') ?? '').trim().toUpperCase()
  if (!ico) return NextResponse.json({ error: 'invalid_ico' }, { status: 400 })
  if (overLimit(`ico:${visitorKey(request.headers)}`, 20)) return NextResponse.json({ error: 'rate_limited' }, { status: 429 })
  // The phone's country first; the other register after (the same IČO can't be in both).
  const order = cc === 'CZ' ? [cz, sk] : [sk, cz]
  for (const look of order) {
    try {
      const company = await look(ico)
      if (company) return NextResponse.json({ company }, { headers: { 'Cache-Control': 'public, max-age=3600' } })
    } catch { /* try the other register */ }
  }
  return NextResponse.json({ error: 'not_found' }, { status: 404 })
}
