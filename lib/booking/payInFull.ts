// "Late bookings pay in full" (Company page → Reminders, company_settings.final_payment_urgent_days).
// A booking made this many days or fewer before pickup is paid in full at booking, so it has no
// balance to invoice. Empty or 0 = rule off. One rule for the Ops reminders, the staff booking
// page and the widget request form.

/** Whole calendar days from `from` to `to` (YYYY-MM-DD or ISO; only the date part is used). */
export function daysBetween(from: string, to: string): number {
  const d = (s: string) => Date.parse(s.slice(0, 10) + 'T00:00:00Z');
  return Math.round((d(to) - d(from)) / 86_400_000);
}

/** The setting as a usable number, or null when the rule is off. */
export function payInFullDays(raw: unknown): number | null {
  const n = typeof raw === 'string' ? parseInt(raw, 10) : typeof raw === 'number' ? raw : NaN;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
}

/** Bookings whose created date is the import date, not when the guest booked: the rule can't judge them. */
const UNKNOWN_BOOKED_DATE_SOURCES = new Set(['bookingmood_csv']);

/**
 * True when a booking made on `bookedOn` for pickup on `pickupOn` falls under the rule.
 * Both dates are YYYY-MM-DD (or ISO strings, cut to the date).
 */
export function isPayInFull(bookedOn: string | null | undefined, pickupOn: string | null | undefined, rawDays: unknown, sourceType?: string | null): boolean {
  const days = payInFullDays(rawDays);
  if (days == null || !bookedOn || !pickupOn) return false;
  if (sourceType && UNKNOWN_BOOKED_DATE_SOURCES.has(sourceType)) return false;
  return daysBetween(bookedOn, pickupOn) <= days;
}
