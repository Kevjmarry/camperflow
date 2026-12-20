// More drivers (migration 200, Epic audit 2026-12-20): a booking can have up to 5 drivers (never
// more than the van's seats where known). Companies that charge from the 3rd driver add an extra
// whose name says "driver" (e.g. "Additional driver (from the 3rd)", €30 per booking); staff see
// a warning when a booking has more drivers than the free ones plus those paid for.

export const MAX_DRIVERS = 5
export const FREE_DRIVERS = 2

/** How many drivers a booking can have: 5, or fewer when the van has fewer seats. */
export function driverCap(seats: number | null | undefined): number {
  return seats != null && seats >= 1 ? Math.min(MAX_DRIVERS, seats) : MAX_DRIVERS
}

// "driver" in the company's guest languages (an extra named like this is the paid extra driver).
const DRIVER_WORDS = /driver|vodič|vodic|řidič|ridic|kierowc|fahrer/i

/** True when an extra's name (any language) is about an additional driver. */
export function isExtraDriverExtra(name_i18n: Record<string, string> | null | undefined, name?: string | null): boolean {
  return [name ?? '', ...Object.values(name_i18n ?? {})].some((n) => DRIVER_WORDS.test(String(n)))
}

/** Drivers beyond the free ones that the booking hasn't paid for (0 when none). */
export function unpaidExtraDrivers(drivers: number, paid: number): number {
  return Math.max(0, drivers - FREE_DRIVERS - Math.max(0, paid))
}
