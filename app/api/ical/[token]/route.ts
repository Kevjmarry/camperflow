import { NextRequest, NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

// Booking system PR 7: iCal export for one vehicle — /api/ical/<secret code>.ics
// For Bookingmood, Airbnb, Google Calendar etc. to block the dates CamperFlow knows about.
// Runs as anon: get_vehicle_ical() (migration 100) only answers for a valid secret code and
// returns busy days without any guest details. No service-role key.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SUMMARY: Record<string, string> = { booked: 'Booked', reserved: 'Reserved', unavailable: 'Unavailable' }

interface IcalEvent { uid: string; start_date: string; end_date: string; kind: string }

/** RFC 5545 TEXT escaping. */
function esc(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n')
}

const icalDate = (d: string) => d.replace(/-/g, '')

export async function GET(_request: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token: raw } = await params
  const token = raw.replace(/\.ics$/i, '')
  if (!UUID_RE.test(token)) return new NextResponse('Not found', { status: 404 })

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { data, error } = await supabase.rpc('get_vehicle_ical', { p_token: token })
  if (error) {
    console.error('[ical] export failed', error)
    return new NextResponse('Error', { status: 500 })
  }
  if (!data) return new NextResponse('Not found', { status: 404 })

  const { vehicle_name, events } = data as { vehicle_name: string; events: IcalEvent[] }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CamperFlow//Vehicle calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(`${vehicle_name} – CamperFlow`)}`,
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.uid}@camperflow`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${icalDate(e.start_date)}`,
      `DTEND;VALUE=DATE:${icalDate(e.end_date)}`,
      `SUMMARY:${SUMMARY[e.kind] ?? 'Unavailable'}`,
      'TRANSP:OPAQUE',
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ]

  return new NextResponse(lines.join('\r\n') + '\r\n', {
    status: 200,
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'inline; filename="calendar.ics"',
      // Not cached: a replaced link must stop working straight away.
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  })
}
