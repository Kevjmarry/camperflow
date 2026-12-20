// Cancellation scale (migration 193, fixed amounts 199): company_settings.cancellation_tiers =
// [{ days, percent } | { days, amount }]: cancelled `days` or more days before pickup → `percent`
// of the price, or a fixed `amount`, is kept (the row with the largest `days` that fits).
// `rental_only` on a % row: the % is of the price without fees and packages (those are refunded
// in full). Pure functions, shared by the widget, guest portal, contract and the staff booking
// page. Nothing is refunded automatically: staff see a suggestion.

export interface CancellationTier { days: number; percent?: number; amount?: number; rental_only?: boolean }

/** Valid rows only, largest `days` first (same rules as valid_cancellation_tiers in the DB). */
export function cancellationTiers(raw: unknown): CancellationTier[] {
  if (!Array.isArray(raw)) return []
  const seen = new Set<number>()
  const out: CancellationTier[] = []
  for (const r of raw) {
    const x = (r ?? {}) as Record<string, unknown>
    const days = Number(x.days)
    if (!Number.isInteger(days) || days < 0 || days > 365 || seen.has(days)) continue
    const hasPct = x.percent !== undefined && x.percent !== null
    const hasAmt = x.amount !== undefined && x.amount !== null
    if (hasPct === hasAmt) continue
    if (hasPct) {
      const percent = Number(x.percent)
      if (!Number.isInteger(percent) || percent < 0 || percent > 100) continue
      seen.add(days)
      out.push(x.rental_only === true ? { days, percent, rental_only: true } : { days, percent })
    } else {
      const amount = Number(x.amount)
      if (!Number.isFinite(amount) || amount < 0 || amount > 100000 || Math.abs(Math.round(amount * 100) - amount * 100) > 1e-6) continue
      seen.add(days)
      out.push({ days, amount })
    }
  }
  return out.sort((a, b) => b.days - a.days)
}

/** The row that applies when cancelling `daysBefore` days before pickup; null when none fits. */
export function cancellationRow(tiers: unknown, daysBefore: number): CancellationTier | null {
  return cancellationTiers(tiers).find((t) => daysBefore >= t.days) ?? null
}

/** % of the price kept when cancelling `daysBefore` days before pickup; null when no % row fits. */
export function cancellationPercent(tiers: CancellationTier[], daysBefore: number): number | null {
  const row = cancellationRow(tiers, daysBefore)
  return row?.percent ?? null
}

/**
 * The fee a row keeps: a fixed amount (never more than the total), or the % of the total, or of
 * the total without fees and packages for a `rental_only` row.
 */
export function cancellationFee(row: CancellationTier, total: number, feesAndPackages = 0): number {
  if (row.amount != null) return Math.round(Math.min(row.amount, Math.max(0, total)) * 100) / 100
  const base = row.rental_only ? Math.max(0, total - feesAndPackages) : total
  return Math.round(base * (row.percent ?? 0)) / 100
}

/** True when the scale keeps fees and packages out of the % (they are refunded in full). */
export function cancellationRentalOnly(raw: unknown): boolean {
  return cancellationTiers(raw).some((t) => t.rental_only === true)
}

/** Whole days from `today` to the pickup date (both YYYY-MM-DD, company time zone). */
export function daysBeforePickup(today: string, pickupDate: string): number {
  return Math.round((Date.parse(`${pickupDate}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

/** One line per row, e.g. "60+ days before pickup: free"; `fmt` supplies the words. */
export function cancellationLines(
  raw: unknown,
  fmt: {
    from: (days: number, percent: number, row: CancellationTier) => string
    range: (from: number, to: number, percent: number, row: CancellationTier) => string
  },
): string[] {
  const tiers = cancellationTiers(raw)
  return tiers.map((t, i) => (i === 0
    ? fmt.from(t.days, t.percent ?? 0, t)
    : fmt.range(t.days, tiers[i - 1].days - 1, t.percent ?? 0, t)))
}

type Translate = (key: string, values: Record<string, string | number>) => string

/**
 * The lines in the guest's language from the widget.quote messages (widget, guest trip page,
 * Pricing preview), plus a closing note when fees and packages are refunded in full.
 */
export function cancellationTexts(raw: unknown, t: Translate, money: (n: number) => string): string[] {
  const lines = cancellationLines(raw, {
    from: (days, percent, row) => row.amount != null
      ? t('cancelFromAmount', { days, amount: money(row.amount) })
      : t(row.rental_only ? 'cancelFromRental' : 'cancelFrom', { days, percent }),
    range: (from, to, percent, row) => row.amount != null
      ? t('cancelRangeAmount', { from, to, amount: money(row.amount) })
      : t(row.rental_only ? 'cancelRangeRental' : 'cancelRange', { from, to, percent }),
  })
  return lines.length && cancellationRentalOnly(raw) ? [...lines, t('cancelFeesRefunded', {})] : lines
}
