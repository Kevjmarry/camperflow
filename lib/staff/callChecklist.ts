import { createClient } from '@/lib/supabase/server'

// Onboarding call checklist (support access PR 2): everything a company needs before it takes
// bookings, on one page, for the call with the customer. Each line is Done or Missing from the
// company's own data; some lines offer one-tap answers that save straight to the setting; each line
// can be marked "Asked, waiting for the customer" with a short note (company_settings.onboarding_call,
// migration 233). Managers and admins only, which includes CamperFlow support inside the company.
// Every read is scoped by company_id.

export type CallLineKey =
  | 'documents' | 'company' | 'vehicles' | 'photos' | 'seasons' | 'prices' | 'minNights' | 'extras'
  | 'pickupTime' | 'returnTime' | 'deposit' | 'paymentSplit' | 'bank' | 'sites' | 'terms' | 'contract'
  | 'guest' | 'sender' | 'widget'

export type CallAnswer =
  | { kind: 'pickupTime' | 'returnTime'; options: string[] }
  | { kind: 'deposit'; options: (number | 'none')[] }
  | { kind: 'paymentSplit'; options: ('30' | '50' | 'full')[] }
  | { kind: 'bank' }

export interface CallLine {
  key: CallLineKey
  done: boolean
  /** What is set now, already formatted ("12:00", "3 of 5 vans", "€1,000"). */
  value: string | null
  href: string
  answer?: CallAnswer
  asked: boolean
  note: string
}

export interface CallChecklist { companyId: string; lines: CallLine[]; currency: string }

type Notes = Record<string, { asked?: unknown; note?: unknown }>

const isUUID = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)
const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0
const hhmm = (v: unknown) => (typeof v === 'string' && /^\d{1,2}:\d{2}/.test(v) ? v.slice(0, 5).padStart(5, '0') : null)

export async function getCallChecklist(locale: string): Promise<CallChecklist | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.id) return null
  const { data: profile } = await supabase.from('staff_profiles')
    .select('company_id, role, can_manage, active').eq('auth_user_id', user.id).maybeSingle()
  const companyId = profile?.company_id
  if (!isUUID(companyId) || profile?.active === false || (profile?.role !== 'admin' && !profile?.can_manage)) return null

  const [company, settings, vehicles, rates, seasons, extras, locations, terms, contract, documents, sender] = await Promise.all([
    supabase.from('companies').select('name, address, email, emergency_accident_phone_primary, emergency_breakdown_phone_primary').eq('id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('pickup_time, dropoff_time, deposit_method, deposit_amount, payments_enabled, payment_first_kind, payment_first_value, payment_iban, booking_currency, contact_phone, contact_whatsapp, pickup_info, guest_content_i18n, setup_state, onboarding_call')
      .eq('id', companyId).maybeSingle(),
    supabase.from('vehicles').select('id, photo_url').eq('company_id', companyId).eq('lifecycle_status', 'active'),
    supabase.from('vehicle_rates').select('vehicle_id, season_id, min_nights').eq('company_id', companyId),
    supabase.from('rate_seasons').select('id, min_nights').eq('company_id', companyId),
    supabase.from('booking_charges').select('id', { count: 'exact', head: true }).eq('company_id', companyId)
      .eq('active', true).in('kind', ['fee', 'extra']).gt('amount', 0),
    supabase.from('company_locations').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
    supabase.from('legal_documents').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('kind', 'terms').is('retired_at', null),
    supabase.from('legal_documents').select('id', { count: 'exact', head: true }).eq('company_id', companyId).eq('kind', 'contract').is('retired_at', null),
    supabase.from('company_documents').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
    supabase.from('company_email_senders').select('address, status').eq('company_id', companyId).maybeSingle(),
  ])

  const c = company.data
  const s = settings.data as Record<string, unknown> | null
  const currency = (s?.booking_currency as string | undefined) || 'EUR'
  const money = (n: number) => new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(n)
  const notes: Notes = (s?.onboarding_call && typeof s.onboarding_call === 'object' && !Array.isArray(s.onboarding_call)) ? s.onboarding_call as Notes : {}
  const done = new Set(Array.isArray((s?.setup_state as { done?: unknown })?.done) ? ((s!.setup_state as { done: unknown[] }).done.filter((x) => typeof x === 'string') as string[]) : [])

  const vans = (vehicles.data ?? []) as { id: string; photo_url: string | null }[]
  const withPhoto = vans.filter((v) => filled(v.photo_url)).length
  const rateRows = (rates.data ?? []) as { vehicle_id: string; season_id: string | null; min_nights: number | null }[]
  const priced = new Set(rateRows.filter((r) => r.season_id === null).map((r) => r.vehicle_id))
  const pricedVans = vans.filter((v) => priced.has(v.id)).length
  const seasonRows = (seasons.data ?? []) as { id: string; min_nights: number | null }[]
  const mins = [...rateRows.map((r) => r.min_nights), ...seasonRows.map((r) => r.min_nights)].filter((n): n is number => typeof n === 'number')
  const pickup = hhmm(s?.pickup_time)
  const ret = hhmm(s?.dropoff_time)
  const depMethod = s?.deposit_method as string | undefined
  const depAmount = typeof s?.deposit_amount === 'number' ? s.deposit_amount : s?.deposit_amount != null ? Number(s.deposit_amount) : null
  const firstKind = s?.payment_first_kind as string | undefined
  const firstValue = s?.payment_first_value != null ? Number(s.payment_first_value) : null
  const i18n = (s?.guest_content_i18n && typeof s.guest_content_i18n === 'object') ? s.guest_content_i18n as Record<string, { pickup_info?: unknown }> : {}
  const guestDone = (filled(s?.contact_phone) || filled(s?.contact_whatsapp))
    && (filled(c?.emergency_accident_phone_primary) || filled(c?.emergency_breakdown_phone_primary))
    && (Object.values(i18n).some((v) => filled(v?.pickup_info)) || filled(s?.pickup_info))
  const senderRow = sender.data as { address: string; status: string } | null

  const base = `/${locale}/staff`
  const line = (key: CallLineKey, isDone: boolean, value: string | null, href: string, answer?: CallAnswer): CallLine => {
    const n = notes[key] ?? {}
    return { key, done: isDone, value, href, answer, asked: n.asked === true, note: typeof n.note === 'string' ? n.note.slice(0, 500) : '' }
  }

  const lines: CallLine[] = [
    line('documents', (documents.count ?? 0) > 0, documents.count ? String(documents.count) : null, `${base}/settings/terms#documents`),
    line('company', !!(filled(c?.name) && filled(c?.address) && filled(c?.email)), null, `${base}/company#company-info`),
    line('vehicles', vans.length > 0, vans.length ? String(vans.length) : null, `${base}/vehicles`),
    line('photos', vans.length > 0 && withPhoto === vans.length, vans.length ? `${withPhoto}/${vans.length}` : null, `${base}/vehicles`),
    line('seasons', seasonRows.length > 0, seasonRows.length ? String(seasonRows.length) : null, `${base}/pricing#seasons`),
    line('prices', vans.length > 0 && pricedVans === vans.length, vans.length ? `${pricedVans}/${vans.length}` : null, `${base}/pricing#vehicle-prices`),
    line('minNights', mins.length > 0, mins.length ? `${Math.min(...mins)}–${Math.max(...mins)}` : null, `${base}/pricing#vehicle-prices`),
    line('extras', (extras.count ?? 0) > 0, extras.count ? String(extras.count) : null, `${base}/pricing#extras`),
    line('pickupTime', !!pickup, pickup, `${base}/company#tab-rules`, { kind: 'pickupTime', options: ['10:00', '12:00', '14:00', '15:00', '16:00'] }),
    line('returnTime', !!ret, ret, `${base}/company#tab-rules`, { kind: 'returnTime', options: ['09:00', '10:00', '11:00', '12:00', '18:00'] }),
    line('deposit', depMethod === 'none' || (depAmount != null && depAmount > 0),
      depMethod === 'none' ? '0' : depAmount != null && depAmount > 0 ? money(depAmount) : null,
      `${base}/company#tab-payments`, { kind: 'deposit', options: ['none', 500, 1000, 1500, 2000] }),
    line('paymentSplit', s?.payments_enabled === true,
      firstKind === 'full' ? '100%' : firstKind === 'percent' && firstValue ? `${firstValue}%` : firstKind === 'fixed' && firstValue ? money(firstValue) : null,
      `${base}/company#tab-payments`, { kind: 'paymentSplit', options: ['30', '50', 'full'] }),
    line('bank', filled(s?.payment_iban), filled(s?.payment_iban) ? `…${String(s!.payment_iban).replace(/\s/g, '').slice(-4)}` : null, `${base}/company#tab-payments`, { kind: 'bank' }),
    line('sites', (locations.count ?? 0) > 0, locations.count ? String(locations.count) : null, `${base}/company#locations`),
    line('terms', (terms.count ?? 0) > 0, null, `${base}/settings/terms`),
    line('contract', (contract.count ?? 0) > 0, null, `${base}/settings/terms#contracts`),
    line('guest', guestDone, null, `${base}/guest-content#contacts`),
    line('sender', senderRow?.status === 'verified', senderRow?.address ?? null, `${base}/settings/messages`),
    line('widget', done.has('widget'), null, `${base}/addons`),
  ]
  return { companyId, lines, currency }
}
