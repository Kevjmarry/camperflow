/** YYYY-MM-DD of an instant in the company's time zone (the server runs in UTC). */
export const companyDay = (iso: string, tz: unknown): string => {
  try { return new Date(iso).toLocaleDateString('en-CA', { timeZone: typeof tz === 'string' && tz ? tz : 'UTC' }) } catch { return iso.slice(0, 10) }
}
