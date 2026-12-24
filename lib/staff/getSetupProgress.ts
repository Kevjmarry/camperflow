import { createClient } from '@/lib/supabase/server'
import { PAID_ADDONS, daysLeft, type PaidAddon } from '@/lib/billing/catalog'

// "Getting started" checklist on Operations: the few things a new company must set up, ticked
// automatically from its own data, plus the optional settings that already have a default.
// Managers and admins only (null for everyone else). Every read is scoped by company_id.

export type SetupStepKey = 'company' | 'vehicles' | 'prices' | 'terms' | 'guest' | 'team'
export interface SetupStep { key: SetupStepKey; done: boolean; href: string; autoDone?: boolean }
export interface SetupDefaults {
  signingIndividual: 'tablet' | 'paper'
  signingCompany: 'tablet' | 'paper'
  driverLimits: boolean
  widgetPrices: boolean
  seasons: number
  lawyerCheck: boolean
}
/** 154: the Setup guide's own progress (company_settings.setup_state). */
export interface SetupState { seen: boolean; skipped: string[]; done: string[] }
export interface SetupProgress { companyId: string; profileId: string | null; steps: SetupStep[]; defaults: SetupDefaults; state: SetupState }

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, 30) : [])
export function parseSetupState(v: unknown): SetupState {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {}
  return { seen: o.seen === true, skipped: strings(o.skipped), done: strings(o.done) }
}

const isUUID = (v: unknown): v is string =>
  typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v)

const filled = (v: unknown) => typeof v === 'string' && v.trim().length > 0

/** Guest information: a contact number, an emergency number and pickup instructions (in any
 *  guest language, or the older single-language field). */
export function guestInfoDone(
  c: { emergency_accident_phone_primary?: string | null; emergency_breakdown_phone_primary?: string | null } | null,
  s: { contact_phone?: string | null; contact_whatsapp?: string | null; pickup_info?: string | null;
       guest_content_i18n?: unknown } | null,
): boolean {
  const i18n = (s?.guest_content_i18n && typeof s.guest_content_i18n === 'object') ? s.guest_content_i18n as Record<string, { pickup_info?: unknown }> : {}
  const pickup = Object.values(i18n).some((v) => filled(v?.pickup_info)) || filled(s?.pickup_info)
  return (filled(s?.contact_phone) || filled(s?.contact_whatsapp))
    && (filled(c?.emergency_accident_phone_primary) || filled(c?.emergency_breakdown_phone_primary))
    && pickup
}

export async function getSetupProgress(locale: string): Promise<SetupProgress | null> {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user?.id) return null
  const { data: profile } = await supabase
    .from('staff_profiles')
    .select('profile_id, company_id, role, can_manage, active')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id
  if (!isUUID(companyId) || profile?.active === false || (profile?.role !== 'admin' && !profile?.can_manage)) return null

  const [company, settings, vehicles, rates, seasons, terms, staff, booking, contracts, reviews] = await Promise.all([
    supabase.from('companies').select('name, address, email, emergency_accident_phone_primary, emergency_breakdown_phone_primary').eq('id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('contract_signing_mode, contract_signing_mode_company, driver_min_age, driver_max_age, driver_min_licence_years, widget_show_prices, contact_phone, contact_whatsapp, pickup_info, guest_content_i18n, setup_state')
      .eq('id', companyId).maybeSingle(),
    supabase.from('vehicles').select('id').eq('company_id', companyId).eq('lifecycle_status', 'active'),
    supabase.from('vehicle_rates').select('vehicle_id').eq('company_id', companyId).is('season_id', null),
    supabase.from('rate_seasons').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
    supabase.from('legal_documents').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('kind', 'terms').is('retired_at', null),
    supabase.from('staff_profiles').select('profile_id', { count: 'exact', head: true }).eq('company_id', companyId),
    supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'online_booking' }),
    supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'digital_contracts' }),
    supabase.from('legal_reviews').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
  ])

  const c = company.data
  const s = settings.data
  const vehicleIds = (vehicles.data ?? []).map((v) => v.id as string)
  const priced = new Set((rates.data ?? []).map((r) => r.vehicle_id as string))
  const base = `/${locale}/staff`

  const steps: SetupStep[] = [
    { key: 'company', done: !!(c?.name?.trim() && c?.address?.trim() && c?.email?.trim()), href: `${base}/company#company-info` },
    { key: 'vehicles', done: vehicleIds.length > 0, href: `${base}/vehicles` },
  ]
  if (booking.data === true) {
    steps.push({ key: 'prices', done: vehicleIds.length > 0 && vehicleIds.every((id) => priced.has(id)), href: `${base}/pricing#vehicle-prices` })
  }
  if (contracts.data === true) {
    steps.push({ key: 'terms', done: (terms.count ?? 0) > 0, href: `${base}/settings/terms` })
  }
  steps.push({ key: 'guest', done: guestInfoDone(c, s), href: `${base}/guest-content#contacts` })
  const state: SetupState = s ? parseSetupState((s as { setup_state?: unknown }).setup_state) : { seen: true, skipped: [], done: [] }
  // Team: a second staff member, or "It's just me for now" ticked in the setup guide.
  const teamAuto = (staff.count ?? 0) > 1
  steps.push({ key: 'team', done: teamAuto || state.done.includes('team'), autoDone: teamAuto, href: `${base}/team` })

  return {
    companyId,
    profileId: (profile?.profile_id as string | undefined) ?? null,
    steps,
    // No settings row: nothing to save "seen" into, so never redirect.
    state,
    defaults: {
      signingIndividual: s?.contract_signing_mode === 'paper' ? 'paper' : 'tablet',
      signingCompany: s?.contract_signing_mode_company === 'paper' ? 'paper' : 'tablet',
      driverLimits: s?.driver_min_age != null || s?.driver_max_age != null || s?.driver_min_licence_years != null,
      widgetPrices: s?.widget_show_prices === true,
      seasons: seasons.count ?? 0,
      lawyerCheck: (reviews.count ?? 0) > 0,
    },
  }
}

// ── Setup guide (154) ────────────────────────────────────────────────────────
// Every step of setting up a company, in order, with what CamperFlow can tick by itself. Steps it
// can't detect (checklists reviewed, widget on the website) are ticked by hand ("Mark as done").

export type GuideStepKey = SetupStepKey | 'addons' | 'documents' | 'extras' | 'contract' | 'checklists' | 'import' | 'notifications' | 'widget' | 'website'
export interface GuideStep {
  key: GuideStepKey
  required: boolean
  minutes: number
  href: string
  /** Done from the company's own data, or ticked by hand. */
  done: boolean
  /** No automatic tick: the guide offers "Mark as done". */
  manual: boolean
  /** Detected automatically, but can also be ticked by hand (team: "It's just me for now"). */
  canMarkDone?: boolean
  /** For canMarkDone steps: done without the manual tick (e.g. a second staff member exists). */
  autoDone?: boolean
}
/** A paid add-on as the guide explains it: on (paid), in trial (days left) or off. */
export interface GuideAddon { key: PaidAddon; state: 'on' | 'trial' | 'off'; days: number }
/** A step hidden because its add-on is off; the guide shows it as locked with the reason. */
export interface LockedStep { key: GuideStepKey; addon: PaidAddon }
export interface SetupGuide { companyId: string; steps: GuideStep[]; state: SetupState; addons: GuideAddon[]; locked: LockedStep[]; defaults: SetupDefaults }

export async function getSetupGuide(locale: string): Promise<SetupGuide | null> {
  const progress = await getSetupProgress(locale)
  if (!progress) return null
  const supabase = await createClient()
  const { companyId, state } = progress
  const [booking, contracts, extras, contract, bookings, push, website, documents, addonRows] = await Promise.all([
    supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'online_booking' }),
    supabase.rpc('company_has_addon', { p_company_id: companyId, p_addon_key: 'digital_contracts' }),
    // Done once a fee or extra has a price: new companies start with the unpriced starter list (2026-12-15).
    supabase.from('booking_charges').select('id', { count: 'exact', head: true }).eq('company_id', companyId)
      .eq('active', true).in('kind', ['fee', 'extra']).gt('amount', 0),
    supabase.from('legal_documents').select('id', { count: 'exact', head: true })
      .eq('company_id', companyId).eq('kind', 'contract').is('retired_at', null),
    supabase.from('bookings').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
    progress.profileId
      ? supabase.from('push_subscriptions').select('id', { count: 'exact', head: true })
          .eq('company_id', companyId).eq('profile_id', progress.profileId)
      : Promise.resolve({ count: 0 }),
    // 159: website, analytics & ads; ticked once source tracking (158) is on.
    supabase.from('company_settings').select('attribution_enabled').eq('id', companyId).maybeSingle(),
    // 168: the company's own documents, stored for the setup reader.
    supabase.from('company_documents').select('id', { count: 'exact', head: true }).eq('company_id', companyId),
    supabase.from('company_addons').select('addon_key, enabled, trial_ends_at').eq('company_id', companyId).in('addon_key', PAID_ADDONS as unknown as string[]),
  ])
  const base = `/${locale}/staff`
  const core = new Map(progress.steps.map((s) => [s.key, s]))
  const manualDone = new Set(state.done)
  const steps: GuideStep[] = []
  const add = (key: GuideStepKey, required: boolean, minutes: number, href: string, done: boolean | null) =>
    steps.push({ key, required, minutes, href, done: done ?? manualDone.has(key), manual: done === null })
  const coreStep = (key: SetupStepKey, minutes: number, required = true) => {
    const s = core.get(key)
    if (s) add(key, required, minutes, s.href, s.done)
  }

  // Epic setup (items 6, 23): the company's own documents first; what they say fills in later steps.
  add('documents', false, 10, `${base}/settings/terms#documents`, (documents.count ?? 0) > 0)
  coreStep('company', 5)
  // Add-ons (Kevin 2026-12-13): what each paid add-on unlocks, before the steps that depend on them.
  add('addons', false, 3, `${base}/settings/billing#your-plan-addons`, null)
  coreStep('vehicles', 10)
  coreStep('prices', 10)
  if (booking.data === true) add('extras', false, 10, `${base}/pricing#extras`, (extras.count ?? 0) > 0)
  // T&Cs: strongly advised, never blocking (Kevin 2026-12-13); the guide keeps asking for them.
  coreStep('terms', 5, false)
  if (contracts.data === true) add('contract', false, 10, `${base}/settings/terms#contracts`, (contract.count ?? 0) > 0)
  add('checklists', false, 5, `${base}/checklists/templates`, null)
  coreStep('guest', 10)
  add('import', false, 5, `${base}/bookings/import`, (bookings.count ?? 0) > 0)
  coreStep('team', 5)
  // A one-person company can't invite anyone: "It's just me for now" ticks the step by hand.
  const team = steps.find((s) => s.key === 'team')
  if (team) { team.canMarkDone = true; team.autoDone = core.get('team')?.autoDone === true }
  add('notifications', false, 2, `${base}/settings/notifications`, (push.count ?? 0) > 0)
  if (booking.data === true) add('widget', false, 10, `${base}/addons`, null)
  if (booking.data === true) add('website', false, 15, `${base}/addons#website-setup`, website.data?.attribution_enabled === true)

  // Add-on states for the explanation, and the steps their add-on hides (shown as locked).
  const rows = (addonRows.data ?? []) as { addon_key: string; enabled: boolean; trial_ends_at: string | null }[]
  const has = { online_booking: booking.data === true, digital_contracts: contracts.data === true } as Record<PaidAddon, boolean>
  const addons: GuideAddon[] = PAID_ADDONS.map((key) => {
    const row = rows.find((r) => r.addon_key === key)
    if (!has[key]) return { key, state: 'off', days: 0 }
    if (row?.trial_ends_at) return { key, state: 'trial', days: Math.max(0, daysLeft(row.trial_ends_at)) }
    return { key, state: 'on', days: 0 }
  })
  const locked: LockedStep[] = [
    ...(has.online_booking ? [] : (['prices', 'extras', 'widget', 'website'] as GuideStepKey[]).map((key) => ({ key, addon: 'online_booking' as PaidAddon }))),
    ...(has.digital_contracts ? [] : (['terms', 'contract'] as GuideStepKey[]).map((key) => ({ key, addon: 'digital_contracts' as PaidAddon }))),
  ]

  return { companyId, steps, state, addons, locked, defaults: progress.defaults }
}
