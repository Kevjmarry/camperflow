// Cancellation scale (migration 193): company_settings.cancellation_tiers = [{ days, percent }]:
// cancelled `days` or more days before pickup → `percent` of the price is kept (the row with the
// largest `days` that fits). Pure functions, shared by the widget, guest portal, contract and the
// staff booking page. Nothing is refunded automatically: staff see a suggestion.

export interface CancellationTier { days: number; percent: number }

/** Valid rows only, largest `days` first (same rules as valid_cancellation_tiers in the DB). */
export function cancellationTiers(raw: unknown): CancellationTier[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  const out: CancellationTier[] = []
  for (const r of raw) {
    const days = Number((r as CancellationTier)?.days)
    const percent = Number((r as CancellationTier)?.percent)
    if (!Number.isInteger(days) || days < 0 || days > 365 || !Number.isInteger(percent) || percent < 0 || percent > 100 || seen.has(days)) continue
    seen.add(days)
    out.push({ days, percent })
  }
  return out.sort((a, b) => b.days - a.days)
}

/** % of the price kept when cancelling `daysBefore` days before pickup; null when no row fits. */
export function cancellationPercent(tiers: CancellationTier[], daysBefore: number): number | null {
  const row = cancellationTiers(tiers).find((t) => daysBefore >= t.days)
  return row ? row.percent : null
}

/** Whole days from `today` to the pickup date (both YYYY-MM-DD, company time zone). */
export function daysBeforePickup(today: string, pickupDate: string): number {
  return Math.round((Date.parse(`${pickupDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

/** One line per row, e.g. "60+ days before pickup: free"; `fmt` supplies the words. */
export function cancellationLines(
  raw: unknown,
  fmt: { from: (days: number, percent: number) => string; range: (from: number, to: number, percent: number) => string },
): string[] {
  const tiers = cancellationTiers(raw)
  return tiers.map((t, i) => (i === 0 ? fmt.from(t.days, t.percent) : fmt.range(t.days, tiers[i - 1].days - 1, t.percent)))
}
