import type { SupabaseClient } from '@supabase/supabase-js'
import { Resend } from 'resend'
import { guestConfirmedEmail, guestDeclinedEmail } from '@/lib/booking/requestEmails'
import { checkinUrl } from '@/lib/guest/checkin'

// Booking system PR 6: email the guest that staff confirmed or declined their request.
// Reads under the logged-in staff user's RLS (own company only). Returns whether it was sent;
// a failed email never undoes the decision.

export async function sendAnswerEmail(
  supabase: SupabaseClient,
  requestId: string,
  kind: 'confirmed' | 'declined',
  bookingNumber?: string | null,
  /** Confirm only: adds the online check-in link (migration 106) when the add-on is on. */
  checkin?: { origin: string; bookingId: string } | null,
): Promise<boolean> {
  try {
    const { data: req } = await supabase
      .from('booking_requests')
      .select('company_id, vehicle_id, pickup_date, return_date, guest_name, guest_email, locale, final_price, currency, staff_note')
      .eq('id', requestId)
      .maybeSingle()
    if (!req) return false

    const [{ data: vehicle }, { data: settings }, { data: company }] = await Promise.all([
      supabase.from('vehicles').select('name').eq('id', req.vehicle_id).eq('company_id', req.company_id).maybeSingle(),
      supabase.from('company_settings').select('name, widget_request_email, booking_currency').eq('id', req.company_id).maybeSingle(),
      supabase.from('companies').select('name, email').eq('id', req.company_id).maybeSingle(),
    ])
    let checkinLink: string | null = null
    if (kind === 'confirmed' && checkin) {
      const [{ data: addon }, { data: booking }] = await Promise.all([
        supabase.from('company_addons').select('enabled').eq('company_id', req.company_id).eq('addon_key', 'digital_contracts').maybeSingle(),
        supabase.from('bookings').select('booking_number, guest_access_token').eq('id', checkin.bookingId).eq('company_id', req.company_id).maybeSingle(),
      ])
      if (addon?.enabled && booking?.guest_access_token) {
        checkinLink = checkinUrl(checkin.origin, req.locale, booking.booking_number, booking.guest_access_token)
      }
    }
    const companyName = settings?.name?.trim() || company?.name || ''
    const replyTo = settings?.widget_request_email?.trim() || company?.email || null

    const input = {
      companyName,
      vehicleName: vehicle?.name ?? '',
      pickupDate: req.pickup_date,
      returnDate: req.return_date,
      guestName: req.guest_name,
      locale: req.locale,
      note: req.staff_note,
      finalPrice: req.final_price == null ? null : Number(req.final_price),
      currency: req.currency ?? settings?.booking_currency ?? null,
      bookingNumber: bookingNumber ?? null,
      checkinUrl: checkinLink,
    }
    const mail = kind === 'confirmed' ? await guestConfirmedEmail(input) : await guestDeclinedEmail(input)

    const resend = new Resend(process.env.RESEND_API_KEY)
    const result = await resend.emails.send({
      from: process.env.EMAIL_FROM ?? 'noreply@camperflow.io',
      to: req.guest_email,
      ...(replyTo ? { replyTo } : {}),
      subject: mail.subject,
      text: mail.text,
    })
    if (result.error) {
      console.error(`[requests/${kind}] email failed`, result.error)
      return false
    }
    return true
  } catch (err) {
    console.error(`[requests/${kind}] email failed`, err)
    return false
  }
}
