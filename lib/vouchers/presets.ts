// Gift voucher quick amounts (migration 228, Kevin 2026-12-27). Pure: used by the widget's voucher form and tests.

export const DEFAULT_VOUCHER_PRESETS = [100, 250, 500]

/** The company's own quick amounts (1–4), else 100 / 250 / 500; only those at or above the minimum
 *  (none left: minimum ×1 / ×2 / ×5). */
export function voucherPresets(o: { min: number; presets?: number[] | null }): number[] {
  const fit = (list: number[]) => list.map(Number).filter((n) => Number.isFinite(n) && n > 0 && n >= o.min).slice(0, 4)
  const own = fit(o.presets ?? [])
  if (own.length) return own
  const base = fit(DEFAULT_VOUCHER_PRESETS)
  return base.length ? base : [o.min, o.min * 2, o.min * 5].map((n) => Math.round(n))
}
