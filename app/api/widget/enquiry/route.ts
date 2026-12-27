import { NextRequest, NextResponse } from 'next/server'
import { emailClient } from '@/lib/email/send'
import { createServiceClient } from '@/lib/supabase/server'
import { overLimit, visitorKey } from '@/lib/address/limit'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MIN_FILL_MS = 3000
// Field limits, so the form can't be used to mail large blocks of text.
const MAX = { name: 200, email: 254, phone: 50, vehicleName: 200, message: 5000 }
// Launch security (226 pass): each enquiry sends an e-mail, so at most 5 per visitor per 10 minutes
// and 30 per company per hour (per server instance; a brake against scripted mail floods).
const VISITOR_MAX = 5
const VISITOR_WINDOW_MS = 10 * 60_000
const COMPANY_MAX = 30
const COMPANY_WINDOW_MS = 60 * 60_000

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const {
    companyId,
    vehicleName,
    pickupDate,
    returnDate,
    name,
    email,
    phone,
    message,
  } = body as Record<string, string>

  // Bot checks (same as the booking request): a hidden field people never fill in, and a minimum
  // time on the form. Bots get a normal-looking success so they don't learn what tripped them.
  const startedAt = Number(body.startedAt)
  if ((typeof body.website === 'string' && body.website.trim()) || !Number.isFinite(startedAt) || Date.now() - startedAt < MIN_FILL_MS) {
    return NextResponse.json({ success: true })
  }

  const tooLong = (v: unknown, max: number) => v !== undefined && v !== null && (typeof v !== 'string' || v.length > max)
  if (tooLong(name, MAX.name) || tooLong(email, MAX.email) || tooLong(phone, MAX.phone)
      || tooLong(vehicleName, MAX.vehicleName) || tooLong(message, MAX.message)) {
    return NextResponse.json({ error: 'Some fields are too long' }, { status: 400 })
  }

  // Validate required fields
  if (!companyId || !UUID_RE.test(companyId)) {
    return NextResponse.json({ error: 'Invalid company' }, { status: 400 })
  }
  if (!name?.trim() || !email?.trim() || !DATE_RE.test(String(pickupDate ?? '')) || !DATE_RE.test(String(returnDate ?? ''))) {
    return NextResponse.json({ error: 'Name, email, pickup date and return date are required' }, { status: 400 })
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return NextResponse.json({ error: 'Invalid email address' }, { status: 400 })
  }
  if (returnDate <= pickupDate) {
    return NextResponse.json({ error: 'Return date must be after pickup date' }, { status: 400 })
  }
  // Counted only for complete, person-speed submissions (the ones that would send an e-mail).
  if (overLimit(`enquiry:${visitorKey(request.headers)}`, VISITOR_MAX, VISITOR_WINDOW_MS)
      || overLimit(`enquiry-company:${companyId.toLowerCase()}`, COMPANY_MAX, COMPANY_WINDOW_MS)) {
    return NextResponse.json({ error: 'rate_limited' }, { status: 429 })
  }

  const supabase = createServiceClient()

  // Fetch company name, widget config + contact email in parallel
  const [{ data: settings }, { data: company }] = await Promise.all([
    supabase.from('company_settings').select('name, widget_public_enabled, widget_request_email').eq('id', companyId).maybeSingle(),
    supabase.from('companies').select('email').eq('id', companyId).maybeSingle(),
  ])

  if (!settings?.widget_public_enabled) {
    return NextResponse.json({ error: 'Widget not available' }, { status: 403 })
  }

  const companyName = (settings as { name: string }).name
  const toEmail = (settings as { widget_request_email?: string | null }).widget_request_email?.trim() || company?.email
  if (!toEmail) {
    return NextResponse.json({ error: 'Company contact email not configured' }, { status: 422 })
  }

  // Determine source for the email (origin header or referer)
  const source =
    request.headers.get('origin') ||
    request.headers.get('referer') ||
    'direct'

  const lines: string[] = [
    `New vehicle enquiry received via ${companyName} availability widget`,
    '',
    '── Customer details ──────────────────────────',
    `Name:    ${name.trim()}`,
    `Email:   ${email.trim()}`,
    phone?.trim() ? `Phone:   ${phone.trim()}` : '',
    '',
    '── Enquiry details ───────────────────────────',
    vehicleName?.trim() ? `Vehicle: ${vehicleName.trim()}` : 'Vehicle: (any available)',
    `Pickup:  ${pickupDate}`,
    `Return:  ${returnDate}`,
    message?.trim() ? `\nMessage:\n${message.trim()}` : '',
    '',
    '── Source ────────────────────────────────────',
    `Company: ${companyName}`,
    `Widget:  ${source}`,
  ].filter(l => l !== undefined)

  try {
    const resend = emailClient()
    const senderEmail = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'
    const resendResult = await resend.emails.send({
      from: senderEmail,
      to: toEmail,
      replyTo: email.trim(),
      subject: `New enquiry from ${name.trim()} – ${companyName}`,
      text: lines.join('\n'),
    })
    if (resendResult.error) throw resendResult.error
  } catch (err: unknown) {
    console.error('[widget/enquiry] email send failed', err)
    return NextResponse.json({ error: 'Failed to send enquiry email' }, { status: 500 })
  }

  return NextResponse.json({ success: true })
}
