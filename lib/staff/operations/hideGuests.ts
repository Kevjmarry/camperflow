// Cleaners and mechanics (Kevin 2027-01-01): no guest names, phones or e-mails anywhere on Operations.
// The rows keep their booking number (the calendar falls back to it).
const GUEST_KEYS = new Set(['customerName', 'customerPhone', 'customerEmail', 'guestName', 'guestPhone', 'guestEmail'])
export function hideGuests<T>(value: T): T {
  if (Array.isArray(value)) return value.map(hideGuests) as T
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = GUEST_KEYS.has(k) ? (typeof v === 'string' ? '' : null) : hideGuests(v)
    }
    return out as T
  }
  return value
}
