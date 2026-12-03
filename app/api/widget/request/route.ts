import { NextRequest, NextResponse } from 'next/server'
import { Resend } from 'resend'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { quote, type PricingData } from '@/lib/booking/pricing'
import { companyRequestEmail, guestRequestEmail } from '@/lib/booking/requestEmails'

// Booking system PR 4: a guest submits a booking request from the widget.
// Runs as anon: the only write is submit_booking_request() (migration 097), which does all the
// checks (switch on, vehicle, free dates, spam limits). This route adds the bot checks, the
// price estimate and the two emails. No service-role key.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const LOCALES = ['en', 'de', 'sk', 'pl', 'cs']
const MIN_FILL_MS = 3000

const STATUS: Record<string, number> = {
  disabled: 403,
  unknown_vehicle: 400,
  invalid_dates: 400,
  invalid_input: 400,
  dates_taken: 409,
  too_many: 429,
  rate_limited: 429,
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  // Bot checks: a hidden field people never fill in, and a minimum time on the form.
  // Bots get a normal-looking success so they don't learn what tripped them.
  const startedAt = Number(body.startedAt)
  if (str(body.website) || !Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MS) {
    return NextResponse.json({ success: true })
  }

  const companyId = str(body.companyId)
  const vehicleId = str(body.vehicleId)
  const pickupDate = str(body.pickupDate)
  const returnDate = str(body.returnDate)
  const name = str(body.name)
  const email = str(body.email)
  const phone = str(body.phone)
  const message = str(body.message)
  const locale = LOCALES.includes(str(body.locale)) ? str(body.locale) : 'en'
  const packageId = str(body.packageId) || null
  const extras: Record<string, number> = {}
  if (body.extras && typeof body.extras === 'object' && !Array.isArray(body.extras)) {
    for (const [k, v] of Object.entries(body.extras as Record<string, unknown>)) {
      const n = Math.floor(Number(v))
      if (k.length <= 100 && Number.isFinite(n) && n > 0 && n <= 99) extras[k] = n
    }
  }

  if (!UUID_RE.test(companyId) || !UUID_RE.test(vehicleId) || (packageId && !UUID_RE.test(packageId))) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  if (!DATE_RE.test(pickupDate) || !DATE_RE.test(returnDate) || returnDate <= pickupDate) {
    return NextResponse.json({ error: 'invalid_dates' }, { status: 400 })
  }
  if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })

  // Estimate with the shared calculator, when the company shows prices.
  const { data: pricingRaw } = await supabase.rpc('get_widget_pricing', { p_company_id: companyId })
  const pricing = (pricingRaw ?? null) as PricingData | null
  const q = pricing ? quote(pricing, { vehicleId, pickupDate, returnDate, extras, packageId }) : null
  const estimatedTotal = q?.ok ? q.total : null

  const source = (request.headers.get('origin') || request.headers.get('referer') || 'direct').slice(0, 500)

  const { data: result, error } = await supabase.rpc('submit_booking_request', {
    p_company_id: companyId,
    p_vehicle_id: vehicleId,
    p_pickup_date: pickupDate,
    p_return_date: returnDate,
    p_guest_name: name,
    p_guest_email: email,
    p_guest_phone: phone || null,
    p_message: message || null,
    p_locale: locale,
    p_extras: extras,
    p_package_id: packageId,
    p_estimated_total: estimatedTotal,
    p_source: source,
  })
  if (error) {
    console.error('[widget/request] submit failed', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
  const res = result as { ok: boolean; id?: string; token?: string; error?: string }
  if (!res.ok) {
    const code = res.error ?? 'invalid_input'
    return NextResponse.json({ error: code }, { status: STATUS[code] ?? 400 })
  }

  // Emails. The request is stored either way, so a mail problem doesn't fail the request.
  try {
    const { data: ctxRaw } = await supabase.rpc('claim_booking_request_notification', {
      p_request_id: res.id,
      p_token: res.token,
    })
    const ctx = ctxRaw as { company_name: string | null; notify_email: string | null; vehicle_name: string | null } | null
    if (ctx) {
      const input = {
        companyName: ctx.company_name ?? '',
        vehicleName: ctx.vehicle_name ?? '',
        pickupDate,
        returnDate,
        guestName: name,
        guestEmail: email,
        guestPhone: phone || null,
        message: message || null,
        estimatedTotal,
        currency: q?.ok ? q.currency : null,
        locale,
        source,
        inboxUrl: `${request.nextUrl.origin}/en/staff/requests`,
      }
      const resend = new Resend(process.env.RESEND_API_KEY)
      const from = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'
      const sends: Promise<unknown>[] = []
      if (ctx.notify_email) {
        const m = companyRequestEmail(input)
        sends.push(resend.emails.send({ from, to: ctx.notify_email, replyTo: email, subject: m.subject, text: m.text }))
      }
      const g = await guestRequestEmail(input)
      sends.push(resend.emails.send({ from, to: email, ...(ctx.notify_email ? { replyTo: ctx.notify_email } : {}), subject: g.subject, text: g.text }))
      const results = await Promise.allSettled(sends)
      results.forEach((r) => {
        if (r.status === 'rejected') console.error('[widget/request] email failed', r.reason)
        else if ((r.value as { error?: unknown })?.error) console.error('[widget/request] email failed', (r.value as { error: unknown }).error)
      })
    }
  } catch (err) {
    console.error('[widget/request] email step failed', err)
  }

  return NextResponse.json({ success: true, requestId: res.id })
}
