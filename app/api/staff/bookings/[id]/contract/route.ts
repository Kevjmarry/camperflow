import { NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { staffBookings, staffBookingRequests } from '@/lib/supabase/staffBookings'
import { buildContractValues, type ContractLine, type ContractSource, type ContractValues } from '@/lib/contracts/fields'
import { templateQuestions } from '@/lib/contracts/template'
import { isUuid } from '@/lib/contracts/signing'
import { loadPricingData } from '@/lib/booking/loadPricing'
import { chargeBookable, localName, quote } from '@/lib/booking/pricing'
import { loadLines } from '@/lib/booking/bookingExtras'
import { REQUEST_QUOTE_COLUMNS, bookingTotal, importedTotalOf, requestQuoteInput, type RequestQuoteRow } from '@/lib/finance/bookingTotal'
import { DRIVER_RULE_COLUMNS, blocksHandover, checkDriver, effectiveRules, hasRules, pickupDate } from '@/lib/booking/driverEligibility'
import { siteLabel } from '@/lib/locations/locations'

const site = (v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) ? v as { name: string; address: string | null } : null)

// Digital contracts, tablet signing (PR C2): the booking's contract for the handover screen.
// GET  → status only (for the contract card): none / draft / signed, signing mode, signed PDF link;
//        for paper signing (PR C3, migration 118) also whether the draft was printed, how a signed
//        contract was signed and links to its signed pages, and whether the user may void it.
// POST → starts or opens the draft (start_contract) and returns the template text, the values
//        filled in from the booking (renter, drivers, vehicle, booked extras with prices, terms)
//        and the questions staff answer. Staff check and correct them on the tablet before signing.
// Runs with the staff member's session (RLS) and every query is scoped to their company.

export const runtime = 'nodejs'

const LOCALES = ['sk', 'cs', 'en', 'de', 'pl'] as const
type Locale = (typeof LOCALES)[number]
const isLocale = (v: unknown): v is Locale => typeof v === 'string' && (LOCALES as readonly string[]).includes(v)

interface Ctx {
  supabase: SupabaseClient
  companyId: string
  staffName: string | null
  canManage: boolean
  booking: {
    id: string; booking_number: string; status: string; pickup_at: string | null; return_at: string | null
    vehicle_id: string | null; customer_name: string | null; customer_email: string | null; customer_phone: string | null
    staff_metadata: Record<string, unknown> | null
    agreed_price: number | string | null
    discount_type: string | null; discount_value: number | string | null; discount_note: string | null
    one_way_fee?: number | string | null
    source_type?: string | null; import_total?: unknown
  }
  variant: 'individual' | 'company'
  renter: Record<string, unknown> | null
  settings: Record<string, unknown> | null
  mode: 'tablet' | 'paper'
  locales: Locale[]
}

async function context(id: string): Promise<Ctx | NextResponse> {
  if (!isUuid(id)) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  const { data: profile } = await supabase
    .from('staff_profiles').select('company_id, name, role, can_manage').eq('auth_user_id', user.id).maybeSingle()
  if (!profile?.company_id) return NextResponse.json({ error: 'forbidden' }, { status: 403 })
  const companyId = profile.company_id as string

  const [{ data: booking }, { data: renter }, { data: settings }] = await Promise.all([
    staffBookings(supabase)
      .select('id, booking_number, status, pickup_at, return_at, vehicle_id, customer_name, customer_email, customer_phone, staff_metadata, agreed_price, discount_type, discount_value, discount_note, one_way_fee, source_type, import_total:source_metadata->raw->>total, pickup_site:company_locations!pickup_location_id(name, address), return_site:company_locations!return_location_id(name, address)')
      .eq('id', id).eq('company_id', companyId).maybeSingle(),
    supabase.from('booking_renters').select('*').eq('booking_id', id).eq('company_id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('company_timezone, contract_pickup_place, contract_pickup_time, contract_return_time, contract_signing_mode, contract_signing_mode_company, booking_price_unit, cancellation_tiers, booking_currency')
      .eq('id', companyId).maybeSingle(),
  ])
  if (!booking) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  const variant = renter?.renter_type === 'company' ? 'company' : 'individual'
  const mode = (variant === 'company' ? settings?.contract_signing_mode_company : settings?.contract_signing_mode) === 'paper' ? 'paper' : 'tablet'

  const { data: templates } = await supabase
    .from('legal_documents').select('locale')
    .eq('company_id', companyId).eq('kind', 'contract').eq('variant', variant).is('retired_at', null)
  const locales = LOCALES.filter((l) => (templates ?? []).some((t) => t.locale === l))

  return {
    supabase, companyId, staffName: (profile.name as string | null) ?? null,
    canManage: profile.role === 'admin' || profile.can_manage === true, booking, variant,
    renter: renter ?? null, settings: settings ?? null, mode, locales,
  }
}

/** Driver eligibility (113): true when a driver fails the company's limits without a manager's override. */
async function driversBlocked(ctx: Ctx): Promise<boolean> {
  const [{ data: s }, { data: drivers }] = await Promise.all([
    ctx.supabase.from('company_settings').select(`company_timezone, ${DRIVER_RULE_COLUMNS.join(', ')}`).eq('id', ctx.companyId).maybeSingle(),
    ctx.supabase.from('booking_drivers').select('date_of_birth, licence_issued_on, licence_categories, override_reason')
      .eq('booking_id', ctx.booking.id).eq('company_id', ctx.companyId),
  ])
  const settings = (s ?? {}) as Record<string, unknown>
  // 195: the van's weight says which licence it needs.
  const vehicleId = ctx.booking.vehicle_id
  const v = vehicleId
    ? (await ctx.supabase.from('vehicles').select('max_weight_kg').eq('id', vehicleId).eq('company_id', ctx.companyId).maybeSingle()).data
    : null
  const rules = effectiveRules(settings, (v?.max_weight_kg as number | null) ?? null)
  const onDate = pickupDate(ctx.booking.pickup_at, settings.company_timezone as string | null)
  if (!hasRules(rules) || !onDate) return false
  return (drivers ?? []).some((d) => blocksHandover(checkDriver(rules, d, onDate), d.override_reason as string | null))
}

/** The booking's open (draft or signed) contract, if any. */
async function openContract(ctx: Ctx) {
  const { data } = await ctx.supabase
    .from('contracts').select('id, status, variant, locale, field_values, pdf_path, pdf_sha256, signed_at, created_at')
    .eq('booking_id', ctx.booking.id).eq('company_id', ctx.companyId).neq('status', 'void').maybeSingle()
  return data
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await context((await params).id)
  if (ctx instanceof NextResponse) return ctx
  const c = await openContract(ctx)
  let pdfUrl: string | null = null
  let method: 'tablet' | 'paper' | null = null
  let scanUrls: string[] = []
  let printed = false
  const bucket = ctx.supabase.storage.from('booking-documents')
  if (c?.status === 'signed' && c.pdf_path) {
    const [{ data }, { data: scans }] = await Promise.all([
      bucket.createSignedUrl(c.pdf_path, 600),
      ctx.supabase.from('contract_paper_scans').select('path').eq('contract_id', c.id).eq('company_id', ctx.companyId).order('page_no'),
    ])
    pdfUrl = data?.signedUrl ?? null
    method = scans?.length ? 'paper' : 'tablet'
    if (scans?.length) {
      const { data: urls } = await bucket.createSignedUrls(scans.map((s) => s.path as string), 600)
      scanUrls = (urls ?? []).map((u) => u.signedUrl).filter((u): u is string => !!u)
    }
  } else if (c?.status === 'draft') {
    const { count } = await ctx.supabase.from('contract_events').select('id', { count: 'exact', head: true })
      .eq('contract_id', c.id).eq('company_id', ctx.companyId).eq('event', 'printed')
    printed = (count ?? 0) > 0
  }
  return NextResponse.json({
    status: c?.status ?? 'none',
    contractId: c?.id ?? null,
    variant: ctx.variant,
    mode: ctx.mode,
    locales: ctx.locales,
    signedAt: c?.signed_at ?? null,
    pdfSha256: c?.status === 'signed' ? c.pdf_sha256 : null,
    pdfUrl,
    method,
    scanUrls,
    printed,
    canManage: ctx.canManage,
  }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await context((await params).id)
  if (ctx instanceof NextResponse) return ctx
  const input = (await request.json().catch(() => null)) as { locale?: unknown } | null
  if (await driversBlocked(ctx)) return NextResponse.json({ error: 'driver_not_eligible' }, { status: 409 })
  const meta = (ctx.booking.staff_metadata ?? {}) as { booking_request?: Record<string, unknown> }
  const req = meta.booking_request ?? null

  // Language: asked for → the open contract's → the guest's booking language → the first template.
  const existing = await openContract(ctx)
  const wanted = [input?.locale, existing?.locale, req?.locale].find((l) => isLocale(l) && ctx.locales.includes(l))
  const locale = (wanted as Locale | undefined) ?? ctx.locales[0]
  if (!locale) return NextResponse.json({ error: 'no_template' }, { status: 409 })

  const { data: started, error } = await ctx.supabase.rpc('start_contract', {
    p_booking_id: ctx.booking.id, p_variant: ctx.variant, p_locale: locale,
  })
  if (error || !started?.ok) {
    const code = (started?.error as string | undefined) ?? 'start_failed'
    return NextResponse.json({ error: code }, { status: code === 'not_found' ? 404 : 409 })
  }
  const { data: contract } = await ctx.supabase
    .from('contracts').select('id, status, locale, field_values, legal_document_id')
    .eq('id', started.contract_id).eq('company_id', ctx.companyId).maybeSingle()
  if (!contract) return NextResponse.json({ error: 'not_found' }, { status: 404 })
  if (contract.status !== 'draft') return NextResponse.json({ error: 'not_draft', status: contract.status }, { status: 409 })
  const { data: template } = await ctx.supabase
    .from('legal_documents').select('title, version, template_body')
    .eq('id', contract.legal_document_id).eq('company_id', ctx.companyId).maybeSingle()
  if (!template?.template_body) return NextResponse.json({ error: 'no_template' }, { status: 409 })

  const values = await bookingValues(ctx, contract.locale as string, req)
  // Corrections staff already saved on this draft win over the booking data.
  const saved = (contract.field_values ?? {}) as ContractValues
  for (const [k, v] of Object.entries(saved)) if (typeof v === 'string' || typeof v === 'boolean') values[k] = v

  return NextResponse.json({
    contractId: contract.id,
    companyId: ctx.companyId,
    locale: contract.locale,
    locales: ctx.locales,
    mode: ctx.mode,
    variant: ctx.variant,
    title: template.title,
    version: template.version,
    body: template.template_body,
    questions: templateQuestions(template.template_body),
    values,
    renterName: (values['renter.signer'] as string) || '',
    renterEmail: (values['renter.email'] as string) || '',
    staffName: ctx.staffName ?? '',
  }, { headers: { 'Cache-Control': 'no-store' } })
}

/** Builds the contract source from the booking and fills in the standard values. */
const DISCOUNT_LABEL: Record<string, string> = { en: 'Discount', de: 'Rabatt', sk: 'Zľava', pl: 'Rabat', cs: 'Sleva' }
const ADJUSTMENT_LABEL: Record<string, string> = { en: 'Price adjustment', de: 'Preisanpassung', sk: 'Úprava ceny', pl: 'Korekta ceny', cs: 'Úprava ceny' }
const ONE_WAY_LABEL: Record<string, string> = { en: 'One-way', de: 'Einweg', sk: 'Jednosmerný prenájom', pl: 'W jedną stronę', cs: 'Jednosměrný pronájem' }

async function bookingValues(ctx: Ctx, locale: string, req: Record<string, unknown> | null): Promise<ContractValues> {
  const { supabase, companyId, booking, settings } = ctx
  let timeZone = (settings?.company_timezone as string) || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }

  const [{ data: drivers }, { data: vehicle }, { data: coded }, saved, { data: eq }, { data: company }] = await Promise.all([
    supabase.from('booking_drivers').select('position, full_name, licence_number')
      .eq('booking_id', booking.id).eq('company_id', companyId).order('position'),
    booking.vehicle_id
      ? supabase.from('vehicles').select('*').eq('id', booking.vehicle_id).eq('company_id', companyId).maybeSingle()
      : Promise.resolve({ data: null }),
    supabase.from('booking_charges').select('id, contract_code')
      .eq('company_id', companyId).not('contract_code', 'is', null),
    loadLines(supabase, companyId, booking.id),
    // Equipment going with the booking (extras phase 5, migration 117): units, serials, parts.
    supabase.rpc('booking_equipment_items', { p_booking_id: booking.id }),
    supabase.from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle(),
  ])
  // Booked extras saved on the booking (migration 114) replace the request's extras. Today's price
  // list is loaded for every booking with a van and dates, so a phone booking without an agreed
  // price gets the same price-list total as the pro forma and Earnings (lib/finance/bookingTotal.ts).
  const pricing = booking.vehicle_id && booking.pickup_at && booking.return_at ? await loadPricingData(supabase, companyId) : null
  const codeOf = new Map((coded ?? []).map((c) => [c.id as string, c.contract_code as string]))
  // Migration 202: coded charges that could be booked for this van and these dates
  // ({{if:extra.CODE.available}}): active, not off for the van, stay length, pickup season.
  let availableCodes: string[] = []
  if (codeOf.size && booking.vehicle_id && booking.pickup_at && booking.return_at) {
    const forCodes = pricing ?? await loadPricingData(supabase, companyId)
    const ymd = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone })
    if (forCodes) {
      availableCodes = [...new Set(forCodes.charges
        .filter((c) => codeOf.has(c.id) && chargeBookable(forCodes, c, booking.vehicle_id!, ymd(booking.pickup_at!), ymd(booking.return_at!)))
        .map((c) => codeOf.get(c.id)!))]
    }
  }

  // What was booked: the request's extras and package, priced with the shared calculator.
  const lines: ContractLine[] = []
  const savedLinesTotal = saved.length ? saved.reduce((a, l) => a + l.amount, 0) : null
  // Guests, package choices (migration 112) and the request's saved discount live on the request itself.
  const { data: guests } = typeof req?.request_id === 'string'
    ? await staffBookingRequests(supabase).select(REQUEST_QUOTE_COLUMNS)
        .eq('id', req.request_id).eq('company_id', companyId).maybeSingle()
    : { data: null }
  const guestRow = guests as RequestQuoteRow
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone })
  const q = pricing && booking.vehicle_id && booking.pickup_at && booking.return_at
    ? quote(pricing, {
        vehicleId: booking.vehicle_id,
        pickupDate: day(booking.pickup_at),
        returnDate: day(booking.return_at),
        extras: saved.length ? {} : (req?.extras ?? {}) as Record<string, number>,
        packageId: saved.length ? null : (req?.package_id as string | null) ?? null,
        ...requestQuoteInput(guestRow),
      })
    : null
  // The total: one rule with the finance reports, pro forma and balance (lib/finance/bookingTotal.ts):
  // agreed price → confirmed request price → rental + saved lines → import file total → today's
  // price list. Never the request's own estimate: a caller can send any number there.
  const rentalLine = q?.ok ? q.lines.find((l) => l.kind === 'rental') : undefined
  const worth = bookingTotal({
    agreedPrice: booking.agreed_price,
    confirmedPrice: req?.final_price,
    savedLinesTotal,
    rental: rentalLine?.amount ?? null,
    calculated: q?.ok ? q.total : null,
    importedTotal: importedTotalOf(booking.source_type, booking.import_total),
    manualDiscount: booking.discount_type ? { type: booking.discount_type, value: booking.discount_value } : null,
    oneWayFee: booking.one_way_fee,
    requestDiscount: q?.ok ? -(q.lines.filter((l) => l.kind === 'discount').reduce((a, l) => a + l.amount, 0)) : null,
  })
  const total: number | null = worth.amount
  const discountLabel = DISCOUNT_LABEL[locale] ?? DISCOUNT_LABEL.en
  if (q?.ok && pricing) {
    const { data: extraRows } = await supabase.from('extras').select('id, name, name_i18n').eq('company_id', companyId)
    const extraName = (id: string | undefined) => {
      const x = (extraRows ?? []).find((e) => e.id === id)
      return (x && (localName(x.name_i18n, locale) || x.name)) || id || ''
    }
    // The request's discount (code, returning guest) is part of a confirmed or price-list total.
    const requestDiscount = worth.source === 'confirmed' || worth.source === 'calculated' || worth.source === 'lines' // [238]
    for (const l of q.lines) {
      if (l.kind === 'one_way') continue // one-way (194): shown with the sites below
      if (l.kind === 'discount') {
        if (requestDiscount && l.amount < 0) {
          const name = guestRow?.discount_name ? `${discountLabel}: ${guestRow.discount_name}` : discountLabel
          lines.push({ kind: 'discount', code: null, name, qty: 1, amount: l.amount })
        }
        continue
      }
      if (saved.length && l.kind !== 'rental') continue
      const charge = l.chargeId ? pricing.charges.find((c) => c.id === l.chargeId) : undefined
      // A package part's extension (e.g. Starlink after the included nights) belongs to the package.
      if (l.kind === 'extension') {
        lines.push({ kind: 'package', code: null, name: `${extraName(l.catalogExtraId)} +${l.extraUnits ?? 0}`, qty: l.quantity, amount: l.amount })
        continue
      }
      lines.push({
        kind: l.kind,
        code: l.chargeId ? codeOf.get(l.chargeId) ?? null : null,
        name: l.kind === 'rental' ? '' : l.kind === 'extra' ? extraName(l.catalogExtraId) : localName(charge?.name_i18n ?? l.name, locale) || charge?.catalog_extra_id || '',
        qty: l.kind === 'extra' ? l.quantity + (l.included ?? 0) : l.quantity,
        amount: l.amount,
      })
    }
  }
  for (const l of saved) {
    const name = localName(l.name_i18n, locale) || l.catalog_extra_id || ''
    if (l.kind === 'extension') {
      lines.push({ kind: 'package', code: null, name: `${name} +${l.extra_units ?? 0}`, qty: l.quantity, amount: l.amount })
      continue
    }
    lines.push({
      kind: l.kind,
      code: l.charge_id ? codeOf.get(l.charge_id) ?? null : null,
      name,
      qty: l.kind === 'extra' ? l.quantity + l.included_quantity : l.quantity,
      amount: l.amount,
    })
  }
  // Manual booking discount (174): a line when it counted in the total.
  if (worth.discount && worth.discount > 0) {
    lines.push({ kind: 'discount', code: null, name: booking.discount_note ? `${discountLabel}: ${booking.discount_note}` : discountLabel, qty: 1, amount: -worth.discount })
  }
  // One-way fee (194/195): its own line, "One-way: A → B"; the total above already counts it.
  const oneWayFee = Number(booking.one_way_fee)
  if (booking.one_way_fee != null && oneWayFee > 0) {
    const siteName = (key: 'pickup_site' | 'return_site') => site((booking as unknown as Record<string, unknown>)[key])?.name ?? ''
    const sites = [siteName('pickup_site'), siteName('return_site')].filter(Boolean).join(' → ')
    const label = ONE_WAY_LABEL[locale] ?? ONE_WAY_LABEL.en
    lines.push({ kind: 'one_way', code: null, name: sites ? `${label}: ${sites}` : label, qty: 1, amount: Math.round(oneWayFee * 100) / 100 })
  }
  // The listed lines always add up to the total: when the total is an agreed / confirmed / imported
  // price that differs from today's lines (staff-edited price, price list changed since), the
  // difference is its own line, "Discount" when the total is lower, "Price adjustment" when higher.
  if (total != null && lines.some((l) => l.kind === 'rental')) {
    const diff = Math.round((total - lines.reduce((a, l) => a + l.amount, 0)) * 100) / 100
    if (Math.abs(diff) >= 0.01) {
      lines.push({ kind: 'discount', code: null, name: diff < 0 ? discountLabel : (ADJUSTMENT_LABEL[locale] ?? ADJUSTMENT_LABEL.en), qty: 1, amount: diff })
    }
  }

  // Terms: the version the guest accepted with the request, else the current one.
  let terms: ContractSource['terms'] = null
  if (typeof req?.request_id === 'string') {
    const { data: acc } = await supabase.from('terms_acceptances').select('legal_document_id')
      .eq('booking_request_id', req.request_id).eq('company_id', companyId)
      .order('accepted_at', { ascending: false }).limit(1).maybeSingle()
    if (acc) {
      const { data: d } = await supabase.from('legal_documents').select('title, published_at')
        .eq('id', acc.legal_document_id).eq('company_id', companyId).maybeSingle()
      if (d) terms = { title: d.title, publishedAt: d.published_at }
    }
  }
  if (!terms) {
    const { data: d } = await supabase.from('legal_documents').select('title, published_at')
      .eq('company_id', companyId).eq('kind', 'terms').eq('locale', locale).is('retired_at', null).maybeSingle()
    if (d) terms = { title: d.title, publishedAt: d.published_at }
  }

  const v = vehicle as Record<string, unknown> | null
  const src: ContractSource = {
    locale, timeZone,
    company: company ?? null,
    bookingNumber: booking.booking_number,
    priceUnit: settings?.booking_price_unit === 'day' ? 'day' : 'night',
    cancellation: (settings?.cancellation_tiers as ContractSource['cancellation']) ?? null,
    currency: (settings as { booking_currency?: string | null } | null)?.booking_currency ?? null,
    pickupAt: booking.pickup_at,
    returnAt: booking.return_at,
    customer: { name: booking.customer_name, email: booking.customer_email, phone: booking.customer_phone },
    renter: ctx.renter as ContractSource['renter'],
    drivers: (drivers ?? []).map((d) => ({ full_name: d.full_name as string, licence_number: (d.licence_number as string | null) ?? null })),
    vehicle: v ? {
      name: (v.name as string) ?? null,
      make: (v.make as string) ?? null,
      model: (v.model as string) ?? null,
      year: (v.year as number) ?? null,
      plate: ((v.registration ?? v.plate) as string) ?? null,
      vin: (v.vin as string) ?? null,
      max_weight_kg: (v.max_weight_kg as number) ?? null,
      seats: (v.seats as number) ?? null,
      berths: (v.berths as number) ?? null,
      child_berths: (v.child_berths as number) ?? null,
      has_gps: typeof v.has_gps === 'boolean' ? v.has_gps : null,
    } : null,
    defaults: {
      // Locations (194): the booking's sites, else the company's contract default.
      pickupPlace: siteLabel(site((booking as unknown as { pickup_site?: unknown }).pickup_site)) || ((settings?.contract_pickup_place as string) ?? null),
      returnPlace: siteLabel(site((booking as unknown as { return_site?: unknown }).return_site)) || null,
      pickupTime: null, // the booking's own times are printed (fields.ts falls back to them)
      returnTime: null,
    },
    lines,
    equipment: equipmentRows(eq, locale),
    total,
    companyCodes: [...new Set(codeOf.values())],
    availableCodes,
    terms,
    staffName: ctx.staffName,
    today: new Date(),
  }
  return buildContractValues(src)
}

type EqI18n = Record<string, string | undefined> | null
/** The booking's equipment list (booking_equipment_items) as contract rows, names in the contract's language. */
function equipmentRows(raw: unknown, locale: string) {
  const r = raw as { ok?: boolean; items?: { name: string; name_i18n: EqI18n; components: EqI18n[] | null; quantity: number; unit_label: string | null; serial: string | null }[] } | null
  if (!r?.ok) return []
  const pick = (v: EqI18n) => v?.[locale]?.trim() || v?.en?.trim() || Object.values(v ?? {}).find((x) => x?.trim()) || ''
  return (r.items ?? []).map((i) => ({
    name: pick(i.name_i18n) || i.name,
    qty: i.quantity,
    unit: i.unit_label,
    serial: i.serial,
    parts: (i.components ?? []).map(pick).filter(Boolean),
  }))
}
