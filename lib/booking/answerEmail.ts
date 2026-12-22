import type { SupabaseClient } from '@supabase/supabase-js'
import { emailClient } from '@/lib/email/send'
import { guestConfirmedEmail, guestDeclinedEmail, emailDate } from '@/lib/booking/requestEmails'
import { checkinUrl } from '@/lib/guest/checkin'
import { loadGuestMessageSetting, withOwnText } from '@/lib/guestMessages/settings'

// Booking system PR 6: email the guest that staff confirmed or declined their request.
// Reads under the logged-in staff user's RLS (own company only). Returns whether it was sent, or
// 'off' when the company switched this e-mail off (Guest messages, 203); a failed email never
// undoes the decision.

export async function sendAnswerEmail(
  supabase: SupabaseClient,
  requestId: string,
  kind: 'confirmed' | 'declined',
  bookingNumber?: string | null,
  /** Confirm only: adds the online check-in link (migration 106) when the add-on is on. */
  checkin?: { origin: string; bookingId: string } | null,
): Promise<boolean | 'off'> {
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
        supabase.rpc('company_has_addon', { p_company_id: req.company_id, p_addon_key: 'digital_contracts' }),
        supabase.from('bookings').select('booking_number, guest_access_token').eq('id', checkin.bookingId).eq('company_id', req.company_id).maybeSingle(),
      ])
      if (addon === true && booking?.guest_access_token) {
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
    const setting = await loadGuestMessageSetting(supabase, req.company_id, kind === 'confirmed' ? 'request_approved' : 'request_declined', req.locale)
    if (!setting.autoSend) return 'off'
    const mail = withOwnText(kind === 'confirmed' ? await guestConfirmedEmail(input) : await guestDeclinedEmail(input), setting.text, {
      customer_name: req.guest_name, vehicle_name: input.vehicleName, pickup_date: emailDate(req.pickup_date, req.locale), return_date: emailDate(req.return_date, req.locale),
      booking_code: bookingNumber ?? null, company_name: companyName,
    })

    const resend = emailClient()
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
