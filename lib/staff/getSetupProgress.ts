import { createClient } from '@/lib/supabase/server'

// "Getting started" checklist on Operations: the few things a new company must set up, ticked
// automatically from its own data, plus the optional settings that already have a default.
// Managers and admins only (null for everyone else). Every read is scoped by company_id.

export type SetupStepKey = 'company' | 'vehicles' | 'prices' | 'terms' | 'guest' | 'team'
export interface SetupStep { key: SetupStepKey; done: boolean; href: string }
export interface SetupDefaults {
  signingIndividual: 'tablet' | 'paper'
  signingCompany: 'tablet' | 'paper'
  driverLimits: boolean
  widgetPrices: boolean
  seasons: number
  lawyerCheck: boolean
}
export interface SetupProgress { companyId: string; steps: SetupStep[]; defaults: SetupDefaults }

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
    .select('company_id, role, can_manage, active')
    .eq('auth_user_id', user.id)
    .maybeSingle()
  const companyId = profile?.company_id
  if (!isUUID(companyId) || profile?.active === false || (profile?.role !== 'admin' && !profile?.can_manage)) return null

  const [company, settings, vehicles, rates, seasons, terms, staff, booking, contracts, reviews] = await Promise.all([
    supabase.from('companies').select('name, address, email, emergency_accident_phone_primary, emergency_breakdown_phone_primary').eq('id', companyId).maybeSingle(),
    supabase.from('company_settings')
      .select('contract_signing_mode, contract_signing_mode_company, driver_min_age, driver_max_age, driver_min_licence_years, widget_show_prices, contact_phone, contact_whatsapp, pickup_info, guest_content_i18n')
      .eq('id', companyId).maybeSingle(),
    supabase.from('vehicles').select('id').eq('company_id', companyId),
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
  steps.push({ key: 'team', done: (staff.count ?? 0) > 1, href: `${base}/team` })

  return {
    companyId,
    steps,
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
