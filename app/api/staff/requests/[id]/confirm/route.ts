import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { sendAnswerEmail } from '@/lib/booking/answerEmail'
import { applySelection } from '@/lib/booking/bookingExtras'
import { requestNext } from '@/lib/payments/server'
import { redeemRequestVoucher, type RequestVoucherResult } from '@/lib/vouchers/redeemRequest'

// Booking system PR 6: staff confirm a booking request. Runs as the logged-in staff user;
// confirm_booking_request() (migration 099, SECURITY INVOKER) checks permission and creates the
// booking under RLS. Then the guest gets a confirmation email.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const STATUS: Record<string, number> = {
  no_permission: 403, not_found: 404, not_pending: 409, expired: 409, dates_taken: 409, invalid_price: 400, invalid_input: 400,
  blocked_client: 409, vehicle_inactive: 409, // 238: the van is sold or archived
}

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!UUID_RE.test(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })

  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })

  const body = (await request.json().catch(() => ({}))) as { price?: unknown; note?: unknown; deposit?: unknown }
  const price = body.price === null || body.price === undefined || body.price === '' ? null : Number(body.price)
  if (price !== null && (!Number.isFinite(price) || price < 0)) {
    return NextResponse.json({ error: 'invalid_price' }, { status: 400 })
  }
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 2000) : ''

  const { data, error } = await supabase.rpc('confirm_booking_request', {
    p_request_id: id,
    p_price: price,
    p_note: note || null,
  })
  // Migration 179: the database refuses to confirm a request from a blocked client.
  if (error && String(error.message ?? '').includes('blocked_client')) {
    return NextResponse.json({ error: 'blocked_client' }, { status: 409 })
  }
  if (error) {
    console.error('[requests/confirm] failed', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
  const res = data as { ok: boolean; error?: string; booking_id?: string; booking_number?: string }
  if (!res.ok) {
    const code = res.error ?? 'server_error'
    return NextResponse.json({ error: code }, { status: STATUS[code] ?? 400 })
  }

  // Extras phase 3 (migration 114): save the requested package / extras / fees on the booking as
  // a price snapshot. The booking already exists, so a failure here is reported, not fatal.
  let extrasSaved = false
  if (res.booking_id) {
    const { data: req } = await supabase.from('booking_requests')
      .select('company_id, extras, package_id, adults, children, package_skip').eq('id', id).maybeSingle()
    if (req?.company_id) {
      const snap = await applySelection(supabase, req.company_id as string, res.booking_id, {
        extras: (req.extras ?? {}) as Record<string, number>, packageId: (req.package_id as string | null) ?? null,
        adults: (req.adults as number | null) ?? null, children: (req.children as number | null) ?? null,
        packageSkip: Array.isArray(req.package_skip) ? (req.package_skip as string[]) : [],
      })
      extrasSaved = snap.ok
      if (!snap.ok) console.error('[requests/confirm] extras snapshot failed', snap.error)
    }
  }

  // Booking for a company (migration 188): the company details from the widget become the renter
  // details (not marked as checked in), so the contract and the guest's online check-in start with
  // them. Never overwrites renter details that already exist. A failure is reported, not fatal.
  let companyRenter = false
  if (res.booking_id) {
    const { data: req } = await supabase.from('booking_requests')
      .select('company_id, guest_company, guest_name, guest_email, guest_phone, guest_street, guest_postal_code, guest_city, guest_country').eq('id', id).maybeSingle()
    const gc = (req?.guest_company ?? null) as Record<string, string> | null
    if (req?.company_id && gc?.name) {
      const { error: rErr } = await supabase.from('booking_renters').upsert({
        booking_id: res.booking_id, company_id: req.company_id, renter_type: 'company',
        company_name: gc.name, company_ico: gc.ico || null, company_dic: gc.dic || null, company_ic_dph: gc.ic_dph || null,
        represented_by: String(req.guest_name ?? '').trim().slice(0, 200) || null,
        email: String(req.guest_email ?? '').trim().toLowerCase() || null,
        phone: String(req.guest_phone ?? '').trim().slice(0, 50) || null,
        // 218: the company's registered address from the widget (filled in from its IČO or typed).
        street: req.guest_street ?? null, postal_code: req.guest_postal_code ?? null,
        city: req.guest_city ?? null, country: req.guest_country ?? null,
      }, { onConflict: 'booking_id', ignoreDuplicates: true })
      companyRenter = !rErr
      if (rErr) console.error('[requests/confirm] company renter failed', rErr)
    }
  }

  const emailed = await sendAnswerEmail(supabase, id, 'confirmed', res.booking_number,
    res.booking_id ? { origin: request.nextUrl.origin, bookingId: res.booking_id } : null)
  // Friends & family (179): the manager chose to ask for the deposit on this free stay. Set before
  // the payment step below, so the deposit request goes out by the company's deposit rules.
  if (res.booking_id && body.deposit === true) {
    const { data: own } = await supabase.from('booking_requests').select('company_id').eq('id', id).maybeSingle()
    const { error: depErr } = await supabase.from('bookings').update({ free_stay_deposit: true })
      .eq('id', res.booking_id).eq('company_id', (own?.company_id as string | undefined) ?? '00000000-0000-0000-0000-000000000000').eq('free_stay', true)
    if (depErr) console.error('[requests/confirm] free stay deposit failed', depErr)
  }

  // Gift vouchers (migration 182): a voucher code sent with the request is used now, before the
  // first payment request, so that request covers only the rest. A failure is reported, not fatal.
  let voucher: RequestVoucherResult = { status: 'none' }
  if (res.booking_id) {
    try { voucher = await redeemRequestVoucher(supabase, id, res.booking_id) }
    catch (e) { console.error('[requests/confirm] voucher failed', e); voucher = { status: 'failed', error: 'failed' } }
  }

  // Guest payments (migration 161): the first payment request (or 100% for a late booking) by the
  // company's terms, as its own e-mail. Nothing when payments are off; a failure is reported only.
  // paymentNote (Kevin 2026-12-23): why no first payment went out, for the staff message. None when
  // payments are off for the company or the stay is free (expected), or when it was created and e-mailed.
  let paymentRequested = false
  let paymentNote: 'own_invoice' | 'no_price' | 'failed' | 'not_emailed' | null = null
  if (res.booking_id) {
    try {
      const pay = await requestNext(supabase, res.booking_id, 'approval', request.nextUrl.origin)
      paymentRequested = pay.ok && pay.created.length > 0
      if (!pay.ok) {
        console.error('[requests/confirm] payment request failed', pay.error)
        paymentNote = pay.error === 'no_price' ? 'no_price' : 'failed'
      } else if ('skipped' in pay && pay.skipped === 'own_invoice') paymentNote = 'own_invoice'
      else if (paymentRequested && 'emailed' in pay && pay.emailed === false) paymentNote = 'not_emailed'
    } catch (e) { console.error('[requests/confirm] payment request failed', e); paymentNote = 'failed' }
  }
  return NextResponse.json({ ok: true, bookingId: res.booking_id, bookingNumber: res.booking_number, emailed, extrasSaved, paymentRequested, paymentNote, voucher, companyRenter })
}
