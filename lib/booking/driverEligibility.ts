// Driver eligibility (migration 113): per-company age and licence rules, checked for every driver
// at guest pre-check-in, contract preparation and handover. A failed check is a warning that a
// manager can override with a reason (booking_drivers.override_*). One calculator for all three.

/** The limits as stored in company_settings (null = no limit). */
export interface DriverRuleSettings {
  driver_min_age: number | null
  driver_max_age: number | null
  driver_min_licence_years: number | null
  insurer_min_age: number | null
  insurer_max_age: number | null
  insurer_min_licence_years: number | null
}

// Licence categories (migration 195): the van's maximum weight says which licence it needs:
// up to 3,500 kg (or unknown) B, so no check; 3,501–7,500 kg C1; over 7,500 kg C.
export const LICENCE_CATEGORIES = ['B', 'BE', 'C1', 'C1E', 'C', 'CE'] as const
export type LicenceCategory = typeof LICENCE_CATEGORIES[number]
export type RequiredLicence = 'B' | 'C1' | 'C'

export function requiredLicence(maxWeightKg: number | null | undefined): RequiredLicence {
  const w = Number(maxWeightKg)
  if (!Number.isFinite(w) || maxWeightKg == null) return 'B'
  return w > 7500 ? 'C' : w > 3500 ? 'C1' : 'B'
}

/** Does a licence with these categories cover the van? C (and CE, C1E) include the smaller ones they need. */
export function licenceCovers(categories: readonly string[] | null | undefined, required: RequiredLicence): boolean {
  if (required === 'B') return true
  const has = new Set(categories ?? [])
  if (required === 'C') return has.has('C') || has.has('CE')
  return has.has('C1') || has.has('C1E') || has.has('C') || has.has('CE')
}

/** The limits that apply: the stricter of the company's own and the insurer's, plus the van's licence. */
export interface DriverRules {
  min_age: number | null
  max_age: number | null
  min_licence_years: number | null
  /** 195: the licence the van needs; 'B' (or absent) = no category check. */
  licence?: RequiredLicence
}

export interface DriverFacts {
  date_of_birth: string | null      // YYYY-MM-DD
  licence_issued_on: string | null  // YYYY-MM-DD
  licence_categories?: string[] | null // 195; null = not given
}

export type DriverReason = 'too_young' | 'too_old' | 'licence_too_new' | 'licence_category'
export type DriverMissing = 'date_of_birth' | 'licence_issued_on' | 'licence_categories'

export interface DriverCheck {
  status: 'ok' | 'fail' | 'unknown'
  reasons: DriverReason[]
  missing: DriverMissing[]
  age: number | null
  licenceYears: number | null
}

export const DRIVER_RULE_COLUMNS = [
  'driver_min_age', 'driver_max_age', 'driver_min_licence_years',
  'insurer_min_age', 'insurer_max_age', 'insurer_min_licence_years',
] as const

const num = (v: unknown): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const maxOf = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.max(a, b))
const minOf = (a: number | null, b: number | null) => (a == null ? b : b == null ? a : Math.min(a, b))

/** `maxWeightKg` (195): the van's maximum weight, for the licence it needs. */
export function effectiveRules(s: Partial<DriverRuleSettings> | null | undefined, maxWeightKg?: number | null): DriverRules {
  return {
    min_age: maxOf(num(s?.driver_min_age), num(s?.insurer_min_age)),
    max_age: minOf(num(s?.driver_max_age), num(s?.insurer_max_age)),
    min_licence_years: maxOf(num(s?.driver_min_licence_years), num(s?.insurer_min_licence_years)),
    ...(requiredLicence(maxWeightKg) !== 'B' ? { licence: requiredLicence(maxWeightKg) } : {}),
  }
}

export const needsCategoryCheck = (r: DriverRules) => !!r.licence && r.licence !== 'B'
export const hasRules = (r: DriverRules) => r.min_age != null || r.max_age != null || r.min_licence_years != null || needsCategoryCheck(r)

/** Which hint the settings screen shows: only the company's own limits filled in, or only the insurer's. */
export function rulesHint(s: Partial<DriverRuleSettings>): 'company_only' | 'insurer_only' | null {
  const own = [s.driver_min_age, s.driver_max_age, s.driver_min_licence_years].some((v) => num(v) != null)
  const ins = [s.insurer_min_age, s.insurer_max_age, s.insurer_min_licence_years].some((v) => num(v) != null)
  return own && !ins ? 'company_only' : ins && !own ? 'insurer_only' : null
}

function parse(d: string | null | undefined): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d ?? '')
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

/** Full years from `from` to `on` (both YYYY-MM-DD): a birthday on `on` counts. */
export function fullYears(from: string, on: string): number | null {
  const a = parse(from), b = parse(on)
  if (!a || !b) return null
  let years = b[0] - a[0]
  if (b[1] < a[1] || (b[1] === a[1] && b[2] < a[2])) years -= 1
  return years
}

/** Checks one driver on the pickup date (YYYY-MM-DD). */
export function checkDriver(rules: DriverRules, d: DriverFacts, onDate: string): DriverCheck {
  const age = d.date_of_birth ? fullYears(d.date_of_birth, onDate) : null
  const licenceYears = d.licence_issued_on ? fullYears(d.licence_issued_on, onDate) : null
  const reasons: DriverReason[] = []
  const missing: DriverMissing[] = []
  if (rules.min_age != null || rules.max_age != null) {
    if (age == null) missing.push('date_of_birth')
    else {
      if (rules.min_age != null && age < rules.min_age) reasons.push('too_young')
      if (rules.max_age != null && age > rules.max_age) reasons.push('too_old')
    }
  }
  if (rules.min_licence_years != null) {
    if (licenceYears == null) missing.push('licence_issued_on')
    else if (licenceYears < rules.min_licence_years) reasons.push('licence_too_new')
  }
  if (needsCategoryCheck(rules)) {
    if (d.licence_categories == null) missing.push('licence_categories')
    else if (!licenceCovers(d.licence_categories, rules.licence!)) reasons.push('licence_category')
  }
  return { status: reasons.length ? 'fail' : missing.length ? 'unknown' : 'ok', reasons, missing, age, licenceYears }
}

/** A failed driver blocks the contract and handover until a manager records an override; so do
 *  missing licence categories for a van that needs more than B (195). Missing dates only warn. */
export const blocksHandover = (c: DriverCheck, overrideReason: string | null | undefined) =>
  (c.status === 'fail' || c.missing.includes('licence_categories')) && !(overrideReason ?? '').trim()

/** The pickup date in the company's time zone, as YYYY-MM-DD. */
export function pickupDate(pickupAt: string | null | undefined, timeZone?: string | null): string | null {
  if (!pickupAt) return null
  const t = new Date(pickupAt)
  if (Number.isNaN(t.getTime())) return /^\d{4}-\d{2}-\d{2}$/.test(pickupAt) ? pickupAt : null
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t)
  } catch {
    return t.toISOString().slice(0, 10)
  }
}
