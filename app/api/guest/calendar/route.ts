import { NextRequest, NextResponse } from 'next/server'
import { getTranslations } from 'next-intl/server'
import { createClient } from '@/lib/supabase/server'
import { guestBookingArgs, readGuestToken } from '@/lib/guest/guestAccess'
import { icalBody, icalEscape, icalUtc } from '@/lib/ical/format'

// Guest portal PR 1: "Add to calendar" — pickup and return as two calendar entries (.ics).
// Only with the booking's secret guest token (get_guest_booking returns nothing otherwise).
// Runs as anon; no service-role key.

const LOCALES = ['en', 'de', 'sk', 'pl', 'cs']
const HOUR = 3_600_000

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams
  const code = (q.get('code') ?? '').trim()
  const token = readGuestToken(q.get('token') ?? undefined)
  const locale = LOCALES.includes(q.get('lang') ?? '') ? q.get('lang')! : 'en'
  if (!code || code.length > 100 || !token) return new NextResponse('Not found', { status: 404 })

  const supabase = await createClient()
  const { data } = await supabase.rpc('get_guest_booking', guestBookingArgs(code, token))
  const b = (Array.isArray(data) ? data[0] : data) as
    | { booking_number: string; pickup_at: string | null; return_at: string | null; company_name: string | null; status: string }
    | undefined
  if (!b || b.status === 'cancelled') return new NextResponse('Not found', { status: 404 })

  const t = await getTranslations({ locale, namespace: 'guestPortal.calendar' })
  const company = b.company_name ?? ''
  const link = `${request.nextUrl.origin}/${locale}/guest?code=${encodeURIComponent(code)}&token=${encodeURIComponent(token)}`
  const stamp = icalUtc(new Date())
  const event = (kind: 'pickup' | 'return', at: string | null) => {
    if (!at) return []
    const start = new Date(at)
    return [
      'BEGIN:VEVENT',
      `UID:${b.booking_number}-${kind}@camperflow`,
      `DTSTAMP:${stamp}`,
      `DTSTART:${icalUtc(start)}`,
      `DTEND:${icalUtc(new Date(start.getTime() + HOUR))}`,
      `SUMMARY:${icalEscape(t(kind, { company }))}`,
      `DESCRIPTION:${icalEscape(t('description', { booking: b.booking_number, link }))}`,
      'END:VEVENT',
    ]
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//CamperFlow//Guest trip//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    ...event('pickup', b.pickup_at),
    ...event('return', b.return_at),
    'END:VCALENDAR',
  ]
  return new NextResponse(icalBody(lines), {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `attachment; filename="${b.booking_number.replace(/[^A-Za-z0-9-]/g, '')}.ics"`,
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex',
    },
  })
}
