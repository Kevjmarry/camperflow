// Locations (migration 194): pickup sites, one-way prices per pair, a home site per van.
// Shared by the widget, the widget request API and the staff pages.

export interface SiteLocation {
  id: string
  name: string
  address: string | null
  map_link: string | null
  pickup_time: string | null // HH:MM, null = the company's time
  return_time: string | null
}

export interface LocationPair { from: string; to: string; fee: number | null }

/** get_widget_locations: only sent when the company has 2 or more active sites. */
export interface WidgetLocations {
  locations: SiteLocation[]
  pairs: LocationPair[]
  /** vehicle id → home site id (vans without one are at every site) */
  vans: Record<string, string>
}

export function toWidgetLocations(raw: unknown): WidgetLocations | null {
  const r = raw as { locations?: SiteLocation[]; pairs?: LocationPair[]; vans?: Record<string, string> } | null
  if (!r || !Array.isArray(r.locations) || r.locations.length < 2) return null
  return {
    locations: r.locations,
    pairs: (r.pairs ?? []).map((p) => ({ from: p.from, to: p.to, fee: p.fee == null ? null : Number(p.fee) })),
    vans: r.vans ?? {},
  }
}

/** Is this van offered at this pickup site? */
export function vanAtSite(locs: WidgetLocations, vehicleId: string, pickupId: string): boolean {
  const home = locs.vans[vehicleId]
  return !home || home === pickupId
}

/** Return sites the guest can pick for a pickup site: the same site, then each one with a pair price. */
export function returnSites(locs: WidgetLocations, pickupId: string): SiteLocation[] {
  return locs.locations.filter((l) => l.id === pickupId || locs.pairs.some((p) => p.from === pickupId && p.to === l.id))
}

/** One-way fee for the pair: 0 for the same site, null when one-way isn't offered (or prices are hidden). */
export function oneWayFee(locs: WidgetLocations, pickupId: string, returnId: string): number | null {
  if (pickupId === returnId) return 0
  return locs.pairs.find((p) => p.from === pickupId && p.to === returnId)?.fee ?? null
}

/** Is the pair allowed at all (same site, or a pair row exists)? */
export function pairAllowed(locs: WidgetLocations, pickupId: string, returnId: string): boolean {
  return pickupId === returnId || locs.pairs.some((p) => p.from === pickupId && p.to === returnId)
}

/** "Name, address" for e-mails, contracts and staff lists. */
export function siteLabel(l: { name: string; address?: string | null } | null | undefined): string {
  if (!l) return ''
  return l.address ? `${l.name}, ${l.address}` : l.name
}
