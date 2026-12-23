/**
 * GET /api/cron/pickup-reminders  (Vercel cron, every morning)
 *
 * Pickup reminder e-mail (migration 187): for companies that switched it on, each confirmed
 * booking gets one e-mail `pickup_reminder_days` before pickup with the trip page and, when
 * online check-in is not done yet (Digital contracts add-on), the check-in link.
 * bookings.pickup_reminder_sent_at is claimed before sending, so a booking never gets it twice;
 * if the e-mail fails the claim is released and the next run tries again.
 *
 * Uses the service-role key like the other crons (approved by Kevin 2026-12-14 for this job):
 * there is no signed-in user. Every read and write is scoped by the booking's company.
 * Secured by CRON_SECRET. Demo companies (frozen demo date) are skipped.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getTranslations } from 'next-intl/server'
import { createServiceClient } from '@/lib/supabase/server'
import { withCronRun } from '@/lib/cron/recordRun'
import { emailClient } from '@/lib/email/send'
import { checkinUrl } from '@/lib/guest/checkin'
import { guestPortalUrl } from '@/lib/payments/server'
import { pickupReminderDue, pickupReminderEmail } from '@/lib/booking/pickupReminder'
import { siteLabel } from '@/lib/locations/locations'
import { loadGuestMessageSetting } from '@/lib/guestMessages/settings'

export const runtime = 'nodejs'
export const maxDuration = 300

const MAX_PER_RUN = 300
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const LOCALES = ['en', 'sk', 'cs', 'pl', 'de']

const validTz = (tz: unknown) => {
  const z = typeof tz === 'string' && tz ? tz : 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone: z }); return z } catch { return 'UTC' }
}

async function run(request: NextRequest) {
  const cronSecret = process.env.CRON_SECRET?.trim()
  const authHeader = (request.headers.get('authorization') ?? '').trim()
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const sb = createServiceClient()
  const origin = (process.env.NEXT_PUBLIC_APP_URL || 'https://app.camperflow.io').replace(/\/+$/, '')
  const from = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'

  const { data: companies, error: cErr } = await sb.from('company_settings')
    .select('id, name, pickup_reminder_days, company_timezone, widget_request_email, contact_phone, default_guest_language, demo_frozen_date')
    .eq('pickup_reminder_email', true)
  if (cErr) return NextResponse.json({ error: cErr.message }, { status: 500 })

  const result = { companies: 0, checked: 0, sent: 0, failed: 0 }
  const now = Date.now()
  for (const c of companies ?? []) {
    const companyId = c.id as string
    if (!UUID_RE.test(companyId) || c.demo_frozen_date) continue
    if (result.checked >= MAX_PER_RUN) break
    result.companies++
    const days = Math.min(14, Math.max(1, Number(c.pickup_reminder_days ?? 3)))
    const timeZone = validTz(c.company_timezone)
    const today = new Date(now).toLocaleDateString('en-CA', { timeZone })

    const [{ data: company }, { data: addon }, { data: bookings, error: bErr }] = await Promise.all([
      sb.from('companies').select('name, email, address').eq('id', companyId).maybeSingle(),
      sb.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'digital_contracts' }),
      sb.from('bookings')
        .select('id, booking_number, status, pickup_at, created_at, customer_name, customer_email, guest_access_token, vehicle_id, pickup_reminder_sent_at, prearrival_reminder_enabled, site:company_locations!pickup_location_id(name, address)')
        .eq('company_id', companyId).eq('status', 'confirmed').is('pickup_reminder_sent_at', null)
        .gt('pickup_at', new Date(now).toISOString())
        .lte('pickup_at', new Date(now + (days + 1) * 86_400_000).toISOString())
        .order('pickup_at').limit(MAX_PER_RUN),
    ])
    if (bErr) { console.error('[cron/pickup-reminders] bookings', companyId, bErr.message); result.failed++; continue }
    const companyName = String(c.name ?? '').trim() || String(company?.name ?? '')
    const replyTo = String(c.widget_request_email ?? '').trim() || (company?.email as string | null) || null

    for (const b of bookings ?? []) {
      if (result.checked >= MAX_PER_RUN) break
      result.checked++
      const pickupDate = new Date(String(b.pickup_at)).toLocaleDateString('en-CA', { timeZone })
      // Staff switched the pre-arrival reminder off for this booking: no automatic e-mail either.
      if (b.prearrival_reminder_enabled === false) continue
      if (!pickupReminderDue({ today, pickupDate, days, status: String(b.status), sentAt: b.pickup_reminder_sent_at as string | null, createdAt: b.created_at as string | null, now })) continue
      let held = false
      try {
        const [{ data: renter }, { data: req }, { data: van }] = await Promise.all([
          sb.from('booking_renters').select('email, submitted_at').eq('booking_id', b.id).eq('company_id', companyId).maybeSingle(),
          sb.from('booking_requests').select('locale').eq('booking_id', b.id).eq('company_id', companyId).maybeSingle(),
          b.vehicle_id ? sb.from('vehicles').select('name').eq('id', b.vehicle_id).eq('company_id', companyId).maybeSingle() : Promise.resolve({ data: null }),
        ])
        const to = (renter?.email as string | null) || (b.customer_email as string | null)
        const token = b.guest_access_token as string | null
        if (!to || !token) continue

        // Claim first: a second run (or a retry) finds it taken and skips.
        const { data: claimed, error: claimErr } = await sb.from('bookings')
          .update({ pickup_reminder_sent_at: new Date().toISOString() })
          .eq('id', b.id).eq('company_id', companyId).is('pickup_reminder_sent_at', null).select('id')
        if (claimErr) throw new Error(claimErr.message)
        if (!claimed?.length) continue
        held = true

        // The language the guest booked in; else the company's default guest language.
        const locale = LOCALES.includes(String(req?.locale ?? '')) ? String(req!.locale)
          : LOCALES.includes(String(c.default_guest_language ?? '')) ? String(c.default_guest_language) : 'en'
        const t = await getTranslations({ locale, namespace: 'pickupReminderEmail' })
        const at = new Date(String(b.pickup_at))
        const own = await loadGuestMessageSetting(sb, companyId, 'pickup_reminder', locale) // Guest messages (203): own text
        const pickupDate = at.toLocaleDateString(locale, { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        const { subject, text } = pickupReminderEmail((k, v) => t(k, v), {
          locale,
          guestName: String(b.customer_name ?? ''),
          companyName,
          vehicleName: String(van?.name ?? ''),
          pickupDate,
          pickupTime: at.toLocaleTimeString(locale, { timeZone, hour: '2-digit', minute: '2-digit' }),
          // Locations (194): the booking's pickup site, else the company's address.
          address: siteLabel((b as unknown as { site?: { name: string; address: string | null } | null }).site ?? null) || String(company?.address ?? '').trim() || null,
          phone: String(c.contact_phone ?? '').trim() || null,
          tripUrl: guestPortalUrl(origin, locale, String(b.booking_number), token),
          checkinUrl: addon === true && !renter?.submitted_at ? checkinUrl(origin, locale, String(b.booking_number), token) : null,
          bookingNumber: String(b.booking_number),
        }, { subject: own.subject, body: own.body, text: own.text }) // Guest messages (203/211)
        const r = await emailClient(companyId).emails.send({ from, to, ...(replyTo ? { replyTo } : {}), subject, text })
        if (r.error) throw new Error(String(r.error.message ?? r.error))
        held = false
        result.sent++
      } catch (e) {
        result.failed++
        // Not sent: release the claim so the next run tries again.
        if (held) await sb.from('bookings').update({ pickup_reminder_sent_at: null }).eq('id', b.id).eq('company_id', companyId)
        console.error('[cron/pickup-reminders] booking', b.id, e instanceof Error ? e.message : e)
      }
    }
  }
  return NextResponse.json({ ok: true, ...result })
}

export const GET = withCronRun('pickup-reminders', run)
