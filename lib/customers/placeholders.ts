// Placeholder contact data that must never identify a client: bookings without a real guest
// ("Unknown guest") and filler phone numbers (+421 000 000 000, 000000). Customers are never
// matched or merged on these, and the returning-guest badge is never shown for them.

const PLACEHOLDER_NAMES = new Set([
  'unknown guest', 'unknown', 'guest', 'unknown customer', 'no name', 'n/a', 'na', '-', '?',
  'neznámy hosť', 'neznámy', 'neznámý host', 'unbekannter gast', 'nieznany gość', 'gość', 'hosť',
])

/** Name as staff see it: without the "[?]" / "?" unverified-name prefix, spaces collapsed. */
function bareName(name: string | null | undefined): string {
  return (name ?? '').replace(/^(\[\?\]|\?)\s*/, '').replace(/\s+/g, ' ').trim().toLowerCase()
}

export function isPlaceholderName(name: string | null | undefined): boolean {
  const n = bareName(name)
  return n === '' || PLACEHOLDER_NAMES.has(n)
}

/** True for empty or filler numbers: only zeros after an optional 1–3 digit country code. */
export function isPlaceholderPhone(phone: string | null | undefined): boolean {
  const digits = (phone ?? '').replace(/\D/g, '')
  if (digits === '') return true
  if (/^0+$/.test(digits)) return true
  return /^\d{1,3}0{6,}$/.test(digits)
}
