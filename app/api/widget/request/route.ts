import { NextRequest, NextResponse } from 'next/server'
import { emailClient } from '@/lib/email/send'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { quote, chargeFitsStay, localName, isSkippable, type PricingData } from '@/lib/booking/pricing'
import { companyRequestEmail, guestRequestEmail, termsFileName } from '@/lib/booking/requestEmails'
import { cleanHoldHours } from '@/lib/booking/holdTime'
import { getTranslations } from 'next-intl/server'
import { termsPublicUrl } from '@/lib/legal/terms'
import { cleanAttribution } from '@/lib/widget/attribution'
import Stripe from 'stripe'
import { depositFor, instantApplies, toInstantConfig } from '@/lib/booking/instant'
import { oneWayFee, pairAllowed, toWidgetLocations, vanAtSite } from '@/lib/locations/locations'
import { cleanPhone } from '@/lib/customers/whatsapp'
import { cleanAddress } from '@/lib/address/lookup'

// Booking system PR 4: a guest submits a booking request from the widget.
// Runs as anon: the only write is submit_booking_request() (migration 097), which does all the
// checks (switch on, vehicle, free dates, spam limits). This route adds the bot checks, the
// price estimate and the two emails. No service-role key.
// T&C (migration 105): passes the accepted version, IP and browser to the function (which
// refuses requests without a current version once the company has published terms), attaches
// the accepted PDF to the guest email and records that it was sent.

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
// A real calendar day (audit 2026-12-27: 2099-02-30 passed the pattern and failed in the database as a 500).
const isDay = (d: string) => DATE_RE.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d
const CODE_RE = /^[A-Z0-9_-]{3,30}$/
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
  terms_required: 400,
  terms_outdated: 409,
  too_many_guests: 400,
  equipment_unavailable: 409,
  extras_rules: 409,
  location_invalid: 400,
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '')

export async function POST(request: NextRequest) {
  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  // A JSON string, number or array is not a request form.
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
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
  // 216: first name + surname from the widget (older callers send one name; the database splits it).
  const firstName = str(body.firstName).slice(0, 200)
  const lastName = str(body.lastName).slice(0, 200)
  const name = firstName && lastName ? `${firstName} ${lastName}` : str(body.name)
  const email = str(body.email)
  // 216: a full international number is required; stored clean (+421900123456).
  const phone = cleanPhone(str(body.phone)) ?? ''
  const whatsapp = typeof body.whatsapp === 'boolean' ? body.whatsapp : null
  const message = str(body.message)
  const locale = LOCALES.includes(str(body.locale)) ? str(body.locale) : 'en'
  let packageId = str(body.packageId) || null
  const termsDocumentId = str(body.termsDocumentId) || null
  const rebookCode = UUID_RE.test(str(body.rebookCode)) ? str(body.rebookCode) : null
  const discountCodeRaw = str(body.discountCode).toUpperCase()
  const discountCode = CODE_RE.test(discountCodeRaw) ? discountCodeRaw : null // discount code (migration 173)
  const testToken = UUID_RE.test(str(body.testToken)) ? str(body.testToken) : null // staff test link (176)
  const stayToken = UUID_RE.test(str(body.stayToken)) ? str(body.stayToken) : null // short-stay link (213)
  const voucherCodeRaw = str(body.voucherCode).toUpperCase()
  const voucherCode = /^[0-9A-F]{4}-[0-9A-F]{4}$/.test(voucherCodeRaw) ? voucherCodeRaw : null // gift voucher (migration 182)
  // Booking for a company (migration 188): name plus optional company ID, tax ID and VAT ID.
  const companyRaw = body.company && typeof body.company === 'object' && !Array.isArray(body.company) ? body.company as Record<string, unknown> : null
  const guestCompany = companyRaw && str(companyRaw.name)
    ? { name: str(companyRaw.name).slice(0, 200), ico: str(companyRaw.ico).slice(0, 20), dic: str(companyRaw.dic).slice(0, 20), ic_dph: str(companyRaw.ic_dph).slice(0, 20) }
    : null
  // Guest address (218): street + town required by the form; older widgets send none (then skipped).
  const guestAddress = cleanAddress(body.address)
  // Locations (194): the guest's pickup and return sites; checked below and again in the database.
  const pickupLocationId = UUID_RE.test(str(body.pickupLocationId)) ? str(body.pickupLocationId) : null
  const returnLocationId = UUID_RE.test(str(body.returnLocationId)) ? str(body.returnLocationId) : null
  const extras: Record<string, number> = {}
  if (body.extras && typeof body.extras === 'object' && !Array.isArray(body.extras)) {
    for (const [k, v] of Object.entries(body.extras as Record<string, unknown>)) {
      const n = Math.floor(Number(v))
      if (k.length <= 100 && Number.isFinite(n) && n > 0 && n <= 99) extras[k] = n
    }
  }

  // Guests and package choices (migration 112); the database function checks them against the vehicle.
  const int = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number(v))
  const adults = int(body.adults)
  const children = int(body.children)
  const packageSkip = Array.isArray(body.packageSkip)
    ? (body.packageSkip as unknown[]).filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 100).slice(0, 30)
    : []
  if ((adults !== null && (!Number.isInteger(adults) || adults < 1 || adults > 99))
      || (children !== null && (!Number.isInteger(children) || children < 0 || children > 99))) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  if (!phone) return NextResponse.json({ error: 'invalid_phone' }, { status: 400 })

  if (!UUID_RE.test(companyId) || !UUID_RE.test(vehicleId) || (packageId && !UUID_RE.test(packageId))
      || (termsDocumentId && !UUID_RE.test(termsDocumentId))) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }
  if (!isDay(pickupDate) || !isDay(returnDate) || returnDate <= pickupDate) {
    return NextResponse.json({ error: 'invalid_dates' }, { status: 400 })
  }
  if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'invalid_input' }, { status: 400 })
  }

  const supabase = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
    // Staff test link (178): the database checks this token when the request is saved, marks it TEST
    // and sends no "new booking request" push for it.
    ...(testToken ? { global: { headers: { 'x-cf-widget-test': testToken } } } : {}),
  })

  // Estimate with the shared calculator, when the company shows prices.
  const { data: pricingRaw } = await supabase.rpc('get_widget_pricing', { p_company_id: companyId })
  let pricing = (pricingRaw ?? null) as PricingData | null
  // Minimum-stay rule (176): the same rule the widget showed the guest.
  if (pricing) {
    const { data: rulesRaw } = await supabase.rpc('get_widget_rules', { p_company_id: companyId })
    if ((rulesRaw as { min_stay_rule?: string } | null)?.min_stay_rule === 'longest') pricing = { ...pricing, minStayRule: 'longest' }
  }
  // Company discounts (migration 172): the same list and date the widget showed the guest.
  if (pricing) {
    const { data: discountsRaw } = await supabase.rpc('get_widget_discounts', { p_company_id: companyId })
    const d = discountsRaw as { today?: string; discounts?: PricingData['discounts']; stack?: PricingData['stack'] } | null
    if (d?.today) pricing = { ...pricing, today: d.today, stack: d.stack ?? null, discounts: (d.discounts ?? []).map((x) => ({ ...x, value: Number(x.value) })) }
    // Discount code (migration 173): checked in the database, then competes with the others (best one wins).
    if (d?.today && discountCode) {
      const { data: codeRaw } = await supabase.rpc('check_discount_code', { p_company_id: companyId, p_code: discountCode })
      const c = codeRaw as NonNullable<PricingData['discounts']>[number] | null
      if (c?.id) pricing = { ...pricing, discounts: [...(pricing.discounts ?? []), { ...c, value: Number(c.value) }] }
      // Audit 2026-12-27: never drop a code the guest was shown silently; when the check is
      // rate-limited, say so (the guest can try again or send without the code).
      else if ((codeRaw as { error?: string } | null)?.error === 'rate_limited') {
        return NextResponse.json({ error: 'rate_limited' }, { status: 429 })
      }
    }
  }
  // Short-stay link (migration 213): checked in the database; it counts only for its own van and
  // dates (no minimum stay there, and its own price per night/day when set).
  let stayOffer: PricingData['stayOffer'] = null
  if (stayToken) {
    const { data: offerRaw } = await supabase.rpc('get_stay_offer', { p_company_id: companyId, p_token: stayToken })
    const o = offerRaw as { vehicle_id?: string; pickup_date?: string; return_date?: string; unit_price?: number | null } | null
    if (o?.vehicle_id === vehicleId && o.pickup_date === pickupDate && o.return_date === returnDate) {
      stayOffer = { vehicleId, pickupDate, returnDate, unitPrice: o.unit_price == null ? null : Number(o.unit_price) }
      if (pricing) pricing = { ...pricing, stayOffer }
    }
  }
  // Pricing rules (migration 192): extras and packages that can't be booked for this many nights
  // (or, 202, in the pickup day's season) are left out, as the widget does.
  if (pricing) {
    const nights = Math.round((Date.parse(returnDate) - Date.parse(pickupDate)) / 86_400_000)
    for (const id of Object.keys(extras)) {
      const c = pricing.charges.find((x) => x.kind === 'extra' && x.catalog_extra_id === id)
      if (c && !chargeFitsStay(c, nights, { seasons: pricing.seasons, pickupDate })) delete extras[id]
    }
    const pkg = packageId ? pricing.charges.find((x) => x.kind === 'package' && x.id === packageId) : undefined
    if (pkg && !chargeFitsStay(pkg, nights, { seasons: pricing.seasons, pickupDate })) packageId = null
  }
  // Locations (194): with 2 or more sites the guest must pick them; the van must be at the pickup
  // site and the pair must be offered. The pair's fee joins the price.
  const { data: locationsRaw } = await supabase.rpc('get_widget_locations', { p_company_id: companyId })
  const locations = toWidgetLocations(locationsRaw)
  if (locations) {
    const known = (id: string | null) => !!id && locations.locations.some((l) => l.id === id)
    if (!known(pickupLocationId) || !known(returnLocationId) || !vanAtSite(locations, vehicleId, pickupLocationId!)
        || !pairAllowed(locations, pickupLocationId!, returnLocationId!)) {
      return NextResponse.json({ error: 'location_invalid' }, { status: 400 })
    }
    if (pricing) pricing = { ...pricing, oneWayFee: oneWayFee(locations, pickupLocationId!, returnLocationId!) }
  }
  // Returning-guest discount (migration 125): checked in the database, priced by the same calculator.
  let rebookPercent: number | null = null
  if (rebookCode) {
    const { data: offer } = await supabase.rpc('get_rebook_offer', { p_company_id: companyId, p_rebook_code: rebookCode })
    rebookPercent = (offer as { percent?: number } | null)?.percent ? Number((offer as { percent: number }).percent) : null
  }
  const q = pricing
    ? quote(pricing, { vehicleId, pickupDate, returnDate, extras, packageId, adults, children, packageSkip: packageId ? packageSkip : [], discountPercent: rebookPercent, autoDiscounts: true })
    : null
  // 176 / 238: the stay must meet the minimum here too under every rule (the widget checks first),
  // and every night must have a price; a valid short-stay link (213) is already allowed by quote().
  if (q && !q.ok && q.reason === 'min_stay') {
    return NextResponse.json({ error: 'min_stay', minNights: q.minNights ?? null }, { status: 400 })
  }
  // An unknown van has no rates at all: the database answers unknown_vehicle for it below.
  if (q && !q.ok && q.reason === 'no_price' && pricing?.rates.some((r) => r.vehicle_id === vehicleId)) {
    return NextResponse.json({ error: 'invalid_dates' }, { status: 400 })
  }
  // Audit 2026-12-27: keep only what the price includes: extras with a bookable charge, at most their
  // max quantity (package-only parts posted as extras, or 10 bike racks, would hold stock unpriced),
  // and the package only when it is priced for this van.
  if (q?.ok) {
    const priced: Record<string, number> = {}
    for (const l of q.lines) {
      if (l.kind === 'extra' && l.catalogExtraId) priced[l.catalogExtraId] = (l.quantity ?? 0) + (l.included ?? 0)
    }
    for (const id of Object.keys(extras)) {
      if (priced[id] > 0) extras[id] = Math.min(extras[id], priced[id])
      else delete extras[id]
    }
    if (packageId && !q.lines.some((l) => l.kind === 'package')) packageId = null
  }
  const estimatedTotal = q?.ok ? q.total : null
  const discountLine = q?.ok ? q.lines.find((l) => l.kind === 'discount') : undefined
  const discountAmount = discountLine ? -discountLine.amount : 0
  // Best one wins (Kevin 2026-12-13): a company discount that beat the returning-guest one.
  const companyDiscountId = discountLine?.discountId ?? null
  // 193: 'add' mode — the returning-guest discount and every company discount together.
  const stacked = pricing?.stack?.mode === 'add'
  const companyDiscountIds = discountLine?.discountIds ?? (companyDiscountId ? [companyDiscountId] : [])

  const source = (request.headers.get('origin') || request.headers.get('referer') || 'direct').slice(0, 500)
  const ip = (request.headers.get('x-forwarded-for')?.split(',')[0] || request.headers.get('x-real-ip') || '').trim().slice(0, 100) || null
  const userAgent = (request.headers.get('user-agent') || '').slice(0, 500) || null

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
    p_terms_document_id: termsDocumentId,
    p_ip: ip,
    p_user_agent: userAgent,
    p_adults: adults,
    p_children: adults === null ? null : children ?? 0,
    p_package_skip: packageId ? packageSkip : [],
  })
  // Extras phase 6 (migration 119): a trigger refuses extras that break the needs / not-with rules.
  if (error?.message === 'extras_rules') return NextResponse.json({ error: 'extras_rules' }, { status: 409 })
  if (error) {
    console.error('[widget/request] submit failed', error)
    return NextResponse.json({ error: 'server_error' }, { status: 500 })
  }
  const res = result as {
    ok: boolean; id?: string; token?: string; error?: string
    terms?: { id: string; version: number; locale: string; title: string; storage_path: string }
  }
  if (!res.ok) {
    const code = res.error ?? 'invalid_input'
    return NextResponse.json({ error: code }, { status: STATUS[code] ?? 400 })
  }

  // 216: the guest's WhatsApp answer (feeds the Send on WhatsApp / Copy message buttons) and the
  // exact name parts (a surname with spaces, "van der Berg", stays whole).
  if (whatsapp !== null || (firstName && lastName)) {
    const { error: detailsError } = await supabase.rpc('set_booking_request_details', {
      p_request_id: res.id, p_token: res.token, p_whatsapp: whatsapp, p_first_name: firstName || null, p_last_name: lastName || null,
    })
    if (detailsError) console.error('[widget/request] contact details not saved', detailsError)
  }

  // Guest address (218): on the request; copied to the booking's renter details and the client on
  // approval. The database checks the token and the limits again; a failure never fails the request.
  if (guestAddress) {
    const { data: kept, error: addrError } = await supabase.rpc('set_booking_request_address', {
      p_request_id: res.id, p_token: res.token, p_street: guestAddress.street, p_postal_code: guestAddress.postal_code || null,
      p_city: guestAddress.city, p_country: guestAddress.country || null,
    })
    if (addrError || kept !== true) console.error('[widget/request] address not kept', addrError?.message ?? kept)
  }

  // Short-stay link (213): one use; this request closes it.
  if (stayOffer && stayToken) {
    const { data: used, error: useError } = await supabase.rpc('use_stay_offer', { p_request_id: res.id, p_token: res.token, p_stay_token: stayToken })
    if (useError || !(used as { ok?: boolean } | null)?.ok) console.error('[widget/request] stay link not closed', useError ?? used)
  }

  // Attach the discount that won to the request (the functions check everything again).
  if (stacked && (companyDiscountIds.length || (rebookCode && rebookPercent))) {
    // 193: returning-guest first, then the company discounts with the total of all of them.
    if (rebookCode && rebookPercent) {
      const { data: applied, error: applyError } = await supabase.rpc('apply_rebook_discount', {
        p_request_id: res.id, p_token: res.token, p_rebook_code: rebookCode, p_amount: discountAmount,
      })
      if (applyError || !(applied as { ok?: boolean } | null)?.ok) console.error('[widget/request] rebook discount not applied', applyError ?? applied)
    }
    if (companyDiscountIds.length) {
      const { data: applied, error: applyError } = await supabase.rpc('apply_request_discounts', {
        p_request_id: res.id, p_token: res.token, p_discount_ids: companyDiscountIds, p_amount: discountAmount, p_code: discountCode,
      })
      if (applyError || !(applied as { ok?: boolean } | null)?.ok) console.error('[widget/request] discounts not applied', applyError ?? applied)
    }
  } else if (companyDiscountId) {
    const { data: applied, error: applyError } = await supabase.rpc('apply_request_discount', {
      p_request_id: res.id, p_token: res.token, p_discount_id: companyDiscountId, p_amount: discountAmount,
      p_code: discountCode,
    })
    if (applyError || !(applied as { ok?: boolean } | null)?.ok) {
      console.error('[widget/request] discount not applied', applyError ?? applied)
    }
  } else if (rebookCode && rebookPercent) {
    const { data: applied, error: applyError } = await supabase.rpc('apply_rebook_discount', {
      p_request_id: res.id, p_token: res.token, p_rebook_code: rebookCode, p_amount: discountAmount,
    })
    if (applyError || !(applied as { ok?: boolean } | null)?.ok) {
      console.error('[widget/request] rebook discount not applied', applyError ?? applied)
    }
  }

  // Gift voucher (migration 182): kept on the request with the most it may cover (the rental price
  // after discounts; without prices, no cap here and staff see the booking total). Used when a
  // manager approves. The database checks the code again; a bad code never fails the request.
  if (voucherCode) {
    const rentalLine = q?.ok ? q.lines.find((l) => l.kind === 'rental') : undefined
    const max = rentalLine ? Math.max(0, Math.round((rentalLine.amount - discountAmount) * 100) / 100) : 100000
    const { data: applied, error: voucherError } = await supabase.rpc('apply_request_voucher', {
      p_request_id: res.id, p_token: res.token, p_code: voucherCode, p_max: max,
    })
    if (voucherError || !(applied as { ok?: boolean } | null)?.ok) console.error('[widget/request] voucher not kept', voucherError ?? applied)
  }

  // Booking for a company (188): kept on the request; copied to the renter details on approval.
  // The database cleans the values again; a failure never fails the request.
  if (guestCompany) {
    const { data: kept, error: companyError } = await supabase.rpc('set_request_company', {
      p_request_id: res.id, p_token: res.token, p_company: guestCompany,
    })
    if (companyError || kept !== true) console.error('[widget/request] company not kept', companyError?.message ?? kept)
  }

  // Locations (194): the chosen sites and the pair's fee, checked again by the database.
  if (locations && pickupLocationId && returnLocationId) {
    const { data: kept, error: siteError } = await supabase.rpc('set_request_locations', {
      p_request_id: res.id, p_token: res.token, p_pickup: pickupLocationId, p_return: returnLocationId,
    })
    if (siteError || !(kept as { ok?: boolean } | null)?.ok) console.error('[widget/request] sites not kept', siteError?.message ?? kept)
  }

  // Where the request came from (158): only after the visitor's consent on the company's site;
  // the database keeps it only when the company switched source tracking on. Never fails the request.
  const attribution = cleanAttribution(body.attribution)
  if (Object.keys(attribution).length) {
    const { error: attrError } = await supabase.rpc('set_request_attribution', {
      p_request_id: res.id, p_token: res.token, p_attribution: attribution,
    })
    if (attrError) console.error('[widget/request] source not stored', attrError.message)
  }

  // Instant booking (migration 189): "Book now" pays a deposit by card on the company's own Stripe
  // account and the booking is confirmed when Stripe says it's paid (Connect webhook). The total and
  // the deposit come from this server's own price, never from the browser, and travel to the webhook
  // in the Checkout session. Not for staff test links or with a gift voucher (those stay requests).
  // The database checks the switch, van and days ahead again and shortens the date hold to 30 minutes.
  // No "request received" e-mails: the guest gets the booking confirmation once the deposit is paid.
  let instantFallback = false
  if (body.instant === true && !testToken && !stayOffer && !voucherCode && estimatedTotal != null && estimatedTotal > 0 && q?.ok) {
    const { data: cfgRaw } = await supabase.rpc('get_widget_instant', { p_company_id: companyId })
    const cfg = toInstantConfig(cfgRaw)
    if (cfg && instantApplies(cfg, vehicleId, pickupDate) && cfg.currency.toUpperCase() === q.currency.toUpperCase()) {
      const amount = depositFor(cfg, estimatedTotal)
      const { data: startRaw } = await supabase.rpc('start_instant_request', {
        p_request_id: res.id, p_token: res.token, p_total: estimatedTotal, p_amount: amount,
      })
      const start = startRaw as { ok: boolean; account?: string; company?: string; currency?: string; email?: string } | null
      if (start?.ok && start.account) {
        const key = process.env.STRIPE_SECRET_KEY
        try {
          if (!key) throw new Error('no stripe key')
          const back = (state: string) => `${request.nextUrl.origin}/${locale}/widget/${companyId}?instant=${state}`
          const metadata = {
            camperflow_instant_request_id: res.id!, camperflow_total: estimatedTotal.toFixed(2), camperflow_amount: amount.toFixed(2),
          }
          const session = await new Stripe(key).checkout.sessions.create({
            mode: 'payment',
            line_items: [{
              quantity: 1,
              price_data: {
                currency: q.currency.toLowerCase(),
                unit_amount: Math.round(amount * 100),
                product_data: { name: `${start.company ?? ''} · ${pickupDate} – ${returnDate}`.slice(0, 250) },
              },
            }],
            customer_email: email,
            locale: locale as NonNullable<Stripe.Checkout.SessionCreateParams['locale']>,
            metadata,
            payment_intent_data: { metadata, description: `Deposit ${pickupDate} – ${returnDate}` },
            client_reference_id: res.id,
            // Stripe's shortest lifetime (30 min, plus a margin); the dates are held as long.
            expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
            success_url: back('paid'),
            cancel_url: back('cancelled'),
          }, { stripeAccount: start.account })
          if (!session.url) throw new Error('no session url')
          return NextResponse.json({
            success: true, requestId: res.id, estimatedTotal, currency: q.currency,
            instant: { url: session.url, amount, currency: q.currency },
          })
        } catch (e) {
          console.error('[widget/request] instant checkout failed', e instanceof Error ? e.message : e)
          // Migration 190: no card payment now, so it becomes an ordinary booking request (usual
          // 48-hour hold and e-mails) instead of leaving the guest's own dates blocked.
          const { data: fellBack } = await supabase.rpc('instant_fallback', { p_request_id: res.id, p_token: res.token })
          if (fellBack !== true) return NextResponse.json({ error: 'payment_unavailable' }, { status: 503 })
          instantFallback = true
        }
      }
    }
  }

  // Test your widget (176): a valid staff test link marks the request TEST; no emails are sent.
  if (testToken) {
    const { data: marked } = await supabase.rpc('mark_request_test', { p_request_id: res.id, p_token: res.token, p_test_token: testToken })
    if ((marked as { ok?: boolean } | null)?.ok) {
      return NextResponse.json({ success: true, requestId: res.id, test: true, estimatedTotal, currency: estimatedTotal != null && q?.ok ? q.currency : null })
    }
  }

  // Staff email (EpicVans, 2026-12-22): the package, its parts taken and the extras, as priced.
  const emailItems = () => {
    if (!pricing || !q?.ok) return []
    const extraName = (catalogId?: string | null) => {
      const c = pricing!.charges.find((x) => x.kind === 'extra' && x.catalog_extra_id === catalogId)
      return c ? localName(c.name_i18n, 'en') || localName(c.name_i18n, locale) : null
    }
    const out: { kind: 'package' | 'part' | 'extra'; name: string; quantity?: number | null; amount?: number | null }[] = []
    const pkgLine = q.lines.find((l) => l.kind === 'package')
    if (pkgLine) {
      out.push({ kind: 'package', name: localName(pkgLine.name, 'en') || localName(pkgLine.name, locale) || 'Package', amount: pkgLine.amount })
      const skip = new Set(packageSkip ?? [])
      for (const item of pricing.package_items.filter((i) => i.package_id === pkgLine.chargeId)) {
        if (skip.has(item.catalog_extra_id) && isSkippable(item, q.units)) continue
        const n = extraName(item.catalog_extra_id)
        if (!n) continue
        const ext = q.lines.filter((l) => l.kind === 'extension' && l.catalogExtraId === item.catalog_extra_id).reduce((a, l) => a + l.amount, 0)
        out.push({ kind: 'part', name: n, amount: ext > 0 ? ext : null })
      }
    }
    for (const l of q.lines.filter((x) => x.kind === 'extra' && (x.quantity > 0 || (x.included ?? 0) > 0))) {
      out.push({ kind: 'extra', name: localName(l.name, 'en') || localName(l.name, locale) || 'Extra', quantity: l.quantity, amount: l.amount })
    }
    return out
  }

  // The company's hold time (215); 48 hours if it can't be read.
  const { data: holdRow } = await supabase.from('company_settings').select('request_hold_hours').eq('id', companyId).maybeSingle()
  const holdHours = cleanHoldHours((holdRow as { request_hold_hours?: number } | null)?.request_hold_hours)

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
        termsTitle: res.terms?.title ?? null,
        termsVersion: res.terms?.version ?? null,
        adults, children,
        items: emailItems(),
        holdHours,
      }
      const resend = emailClient(companyId)
      const from = process.env.EMAIL_FROM ?? 'noreply@camperflow.io'
      const sends: Promise<unknown>[] = []
      if (ctx.notify_email) {
        const m = companyRequestEmail(input)
        sends.push(resend.emails.send({ from, to: ctx.notify_email, replyTo: email, subject: m.subject, text: m.text }))
      }
      // Durable medium: the exact T&C PDF the guest accepted goes with their email.
      let attachments: { filename: string; content: Buffer }[] | undefined
      if (res.terms) {
        const pdf = await fetch(termsPublicUrl(res.terms.storage_path)).catch(() => null)
        if (pdf?.ok) {
          const tm = await getTranslations({ locale, namespace: 'bookingRequestEmail' })
          attachments = [{ filename: termsFileName(input.companyName, tm('termsFile'), res.terms.title), content: Buffer.from(await pdf.arrayBuffer()) }]
        } else {
          console.error('[widget/request] terms PDF not loaded', { status: pdf?.status })
        }
      }
      // Guest messages (203): the company's own text, or no e-mail when it switched this one off.
      const { data: gmRaw } = await supabase.rpc('get_order_guest_message', { p_kind: 'request', p_id: res.id, p_token: res.token, p_key: 'request_received' })
      const gm = gmRaw as { ok?: boolean; auto_send?: boolean; text?: string | null; subject?: string | null; body?: string | null } | null
      const guestOn = !(gm?.ok && gm.auto_send === false)
      if (guestOn) {
        // Whole-e-mail editor (211): the company's subject/body, else its own paragraph (203).
        const g = await guestRequestEmail(input, { subject: gm?.subject, body: gm?.body, text: gm?.text })
        sends.push(resend.emails.send({ from, to: email, ...(ctx.notify_email ? { replyTo: ctx.notify_email } : {}), subject: g.subject, text: g.text, ...(attachments ? { attachments } : {}) }))
      }
      const results = await Promise.allSettled(sends)
      results.forEach((r) => {
        if (r.status === 'rejected') console.error('[widget/request] email failed', r.reason)
        else if ((r.value as { error?: unknown })?.error) console.error('[widget/request] email failed', (r.value as { error: unknown }).error)
      })
      // Record that the guest got the T&C PDF (the guest email is the last one sent).
      const guestResult = guestOn ? results[results.length - 1] : undefined
      const messageId = guestResult?.status === 'fulfilled'
        ? (guestResult.value as { data?: { id?: string } | null })?.data?.id
        : undefined
      if (attachments && messageId) {
        await supabase.rpc('mark_terms_emailed', { p_request_id: res.id, p_token: res.token, p_message_id: messageId })
      }
    }
  } catch (err) {
    console.error('[widget/request] email step failed', err)
  }

  // Quoted total for the widget's request_sent event (ad value / return on ad spend). Null when the
  // company hides prices. Never any guest personal data.
  return NextResponse.json({
    success: true, requestId: res.id, holdHours, estimatedTotal, currency: estimatedTotal != null && q?.ok ? q.currency : null,
    ...(instantFallback ? { instantFallback: true } : {}),
  })
}
