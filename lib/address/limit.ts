// Guest address (218): a light per-visitor limit for the lookup routes, so the free services
// (Photon, RPO, ARES) are not hammered through us. Per server instance; good enough as a brake.

const hits = new Map<string, number[]>()

export function overLimit(key: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now()
  const list = (hits.get(key) ?? []).filter(t => now - t < windowMs)
  list.push(now)
  hits.set(key, list)
  if (hits.size > 5000) for (const [k, v] of hits) if (v.every(t => now - t >= windowMs)) hits.delete(k)
  return list.length > max
}

export function visitorKey(headers: Headers): string {
  return (headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || headers.get('x-real-ip') || 'unknown'
}
