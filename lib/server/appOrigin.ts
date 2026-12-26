// Launch security (226 pass): the origin for links the server builds (e-mailed guest links,
// Stripe return pages, the calendar sync's call to itself). The request's own Host is used only
// when it is one of this app's known addresses: the configured app URL (NEXT_PUBLIC_APP_URL /
// NEXT_PUBLIC_SITE_URL), the live domains, or this Vercel deployment's own URLs (so previews keep
// linking to themselves). Any other Host falls back to the configured app URL, so a forged Host
// header can't point a link, or the sync's CRON_SECRET, at someone else's server.

const LIVE_ORIGINS = ['https://app.camperflow.io', 'https://camperflow.vercel.app']

function configuredOrigin(): string {
  for (const v of [process.env.NEXT_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_SITE_URL]) {
    try { if (v?.trim()) return new URL(v.trim()).origin } catch { /* not a URL: next */ }
  }
  return LIVE_ORIGINS[0]
}

function knownHosts(): Set<string> {
  const hosts = new Set<string>()
  for (const v of [process.env.NEXT_PUBLIC_APP_URL, process.env.NEXT_PUBLIC_SITE_URL, ...LIVE_ORIGINS]) {
    try { if (v?.trim()) hosts.add(new URL(v.trim()).host) } catch { /* skip */ }
  }
  // Set by Vercel itself (host names without a scheme).
  for (const h of [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL]) {
    if (h?.trim()) hosts.add(h.trim().toLowerCase())
  }
  return hosts
}

/** This app's origin for the given request URL (no trailing slash). */
export function appOrigin(requestUrl: string | URL): string {
  let u: URL
  try { u = new URL(String(requestUrl)) } catch { return configuredOrigin() }
  if (process.env.NODE_ENV === 'development' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')) return u.origin
  if (u.protocol === 'https:' && knownHosts().has(u.host.toLowerCase())) return u.origin
  return configuredOrigin()
}
