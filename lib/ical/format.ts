// iCalendar (RFC 5545) helpers shared by the vehicle calendar export (/api/ical/…) and the
// guest "add to calendar" download (guest portal PR 1).

/** RFC 5545 TEXT escaping. */
export function icalEscape(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

/** A UTC date-time, e.g. 20270101T120000Z (also used for DTSTAMP). */
export function icalUtc(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/** Joins the lines with CRLF, as the format requires. */
export const icalBody = (lines: string[]) => lines.join('\r\n') + '\r\n'
