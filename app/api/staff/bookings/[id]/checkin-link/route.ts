import { NextRequest, NextResponse } from 'next/server'
import { emailClient } from '@/lib/email/send'
import { createClient } from '@/lib/supabase/server'
import { checkinUrl, guestLocale } from '@/lib/guest/checkin'
import { checkinLinkEmail } from '@/lib/guest/checkinEmail'
import { loadGuestMessageSetting, withOwnText } from '@/lib/guestMessages/settings'

// Online check-in (migration 106): staff email the guest their check-in link.
// Runs with the staff member's own session: RLS only returns bookings of their own company.

export const runtime = 'nodejs'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { locale?: string }
  const locale = guestLocale(body.locale)

  const { data: booking } = await supabase
    .from('bookings')
    .select('company_id, booking_number, guest_access_token, customer_name, customer_email, pickup_at, status')
    .eq('id', id)
    .maybeSingle()
  if (!booking) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (booking.status === 'cancelled') return NextResponse.json({ error: 'cancelled' }, { status: 409 })
  if (!booking.customer_email) return NextResponse.json({ error: 'no_email' }, { status: 400 })

  const [{ data: addon }, { data: settings }, { data: company }] = await Promise.all([
    supabase.rpc('company_has_addon', { p_company_id: booking.company_id, p_addon_key: 'digital_contracts' }),
    supabase.from('company_settings').select('name, widget_request_email, company_timezone').eq('id', booking.company_id).maybeSingle(),
    supabase.from('companies').select('name, email').eq('id', booking.company_id).maybeSingle(),
  ])
  if (addon !== true) return NextResponse.json({ error: 'disabled' }, { status: 403 })

  const companyName = settings?.name?.trim() || company?.name || ''
  const replyTo = settings?.widget_request_email?.trim() || company?.email || null
  let pickupDate: string | null = null
  if (booking.pickup_at) {
    try {
      pickupDate = new Date(booking.pickup_at).toLocaleDateString(locale, { dateStyle: 'long', timeZone: settings?.company_timezone || 'UTC' })
    } catch {
      pickupDate = String(booking.pickup_at).slice(0, 10)
    }
  }

  const own = await loadGuestMessageSetting(supabase, booking.company_id, 'checkin_link', locale)
  const mail = withOwnText(await checkinLinkEmail({
    locale,
    guestName: booking.customer_name ?? '',
    companyName,
    bookingNumber: booking.booking_number,
    pickupDate,
    url: checkinUrl(request.nextUrl.origin, locale, booking.booking_number, booking.guest_access_token),
  }), own.text, { customer_name: booking.customer_name, booking_code: booking.booking_number, company_name: companyName, pickup_date: pickupDate })
  const resend = emailClient()
  const result = await resend.emails.send({
    from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io',
    to: booking.customer_email,
    ...(replyTo ? { replyTo } : {}),
    subject: mail.subject,
    text: mail.text,
  })
  if (result.error) {
    console.error('[checkin-link] email failed', result.error)
    return NextResponse.json({ error: 'send_failed' }, { status: 502 })
  }
  return NextResponse.json({ sent: true })
}
