// Guest address (migration 218): address suggestions (Photon, OpenStreetMap, free and keyless) and
// company details from the public business registers (SK: RPO of the Statistical Office, CZ: ARES).
// Pure parsers here; the widget API routes fetch, and the forms call those routes.

export interface AddressParts {
  street: string
  postal_code: string
  city: string
  country: string
}

export interface AddressHit extends AddressParts {
  /** ISO 3166-1 alpha-2, upper case ('SK'), or '' when unknown. */
  countrycode: string
  /** One line for the suggestion list: "Vlčie hrdlo 1, 821 07 Bratislava, Slovensko". */
  label: string
}

export interface CompanyHit extends AddressParts {
  name: string
  ico: string
  dic: string
}

export const EMPTY_ADDRESS: AddressParts = { street: '', postal_code: '', city: '', country: '' }

const s = (v: unknown): string => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '')

/** "Vlčie hrdlo 1, 821 07 Bratislava, Slovensko" (empty parts left out). */
export function addressLine(a: Partial<AddressParts>): string {
  const town = [s(a.postal_code), s(a.city)].filter(Boolean).join(' ')
  return [s(a.street), town, s(a.country)].filter(Boolean).join(', ')
}

/** Street and city are required; postcode and country are kept when given. */
export function addressComplete(a: Partial<AddressParts>): boolean {
  return s(a.street) !== '' && s(a.city) !== ''
}

/** Trimmed and cut to the database limits (218 / 106). */
export function cleanAddress(raw: unknown): AddressParts | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const a = {
    street: s(r.street).slice(0, 200),
    postal_code: s(r.postal_code).slice(0, 20),
    city: s(r.city).slice(0, 100),
    country: s(r.country).slice(0, 100),
  }
  return addressComplete(a) ? a : null
}

// ── Photon ────────────────────────────────────────────────────────────────────
/** Photon GeoJSON → address suggestions (houses and streets first; towns and postcodes after). */
/** A postcode search ("811 01", "00-001"): the town line comes first, its streets after. */
export function looksLikePostcode(q: string): boolean {
  return /^\s*\d[\d\s-]{2,}/.test(q)
}

export function parsePhoton(json: unknown, preferCountry = '', townFirst = false): AddressHit[] {
  const features = (json as { features?: unknown[] } | null)?.features
  if (!Array.isArray(features)) return []
  const out: AddressHit[] = []
  const seen = new Set<string>()
  for (const f of features) {
    const p = (f as { properties?: Record<string, unknown> } | null)?.properties
    if (!p) continue
    const type = s(p.type)
    const house = s(p.housenumber)
    const streetName = s(p.street) || (type === 'street' ? s(p.name) : '')
    // Villages without street names: "Obec 123" (the town plus the house number).
    const town = s(p.city) || s(p.town) || s(p.village) || s(p.locality) || (['city', 'district', 'locality'].includes(type) ? s(p.name) : '')
    const street = streetName ? [streetName, house].filter(Boolean).join(' ') : house ? [s(p.locality) || town, house].filter(Boolean).join(' ') : ''
    const postal = s(p.postcode) || (s(p.osm_value) === 'postcode' ? s(p.name) : '')
    const hit: AddressHit = {
      street, postal_code: postal, city: town, country: s(p.country),
      countrycode: s(p.countrycode).toUpperCase(), label: '',
    }
    if (!hit.street && !hit.city && !hit.postal_code) continue
    hit.label = addressLine(hit)
    if (seen.has(hit.label)) continue
    seen.add(hit.label)
    out.push(hit)
  }
  const rank = (h: AddressHit) => (preferCountry && h.countrycode === preferCountry.toUpperCase() ? 0 : 2) + (h.street ? (townFirst ? 1 : 0) : (townFirst ? 0 : 1))
  return out.map((h, i) => ({ h, i })).sort((a, b) => rank(a.h) - rank(b.h) || a.i - b.i).map(x => x.h)
}

// ── Company registers ────────────────────────────────────────────────────────
/** IČO: 8 digits (SK and CZ); shorter SK numbers are padded with leading zeros. */
export function cleanIco(raw: string): string | null {
  const d = s(raw).replace(/\s+/g, '')
  if (!/^\d{6,8}$/.test(d)) return null
  return d.padStart(8, '0')
}

type Dated = { validTo?: string | null; validFrom?: string | null }
const current = <T extends Dated>(list: unknown): T | null => {
  if (!Array.isArray(list) || list.length === 0) return null
  const items = list as T[]
  return items.find(x => !x?.validTo) ?? items[items.length - 1] ?? null
}

/** SK RPO: https://api.statistics.sk/rpo/v1/search?identifier=ICO */
export function parseRpo(json: unknown, ico: string): CompanyHit | null {
  const results = (json as { results?: unknown[] } | null)?.results
  if (!Array.isArray(results) || results.length === 0) return null
  const r = results[0] as Record<string, unknown>
  const name = s(current<Dated & { value?: string }>(r.fullNames)?.value)
  if (!name) return null
  const a = current<Dated & {
    street?: string; buildingNumber?: string | number; regNumber?: string | number
    postalCodes?: unknown[]; municipality?: { value?: string }; country?: { value?: string }
  }>(r.addresses)
  const reg = s(a?.regNumber)
  const num = s(a?.buildingNumber)
  const number = reg && reg !== '0' && num && reg !== num ? `${reg}/${num}` : num || (reg !== '0' ? reg : '')
  const city = s(a?.municipality?.value)
  const street = [s(a?.street) || (number ? city : ''), number].filter(Boolean).join(' ')
  const postal = Array.isArray(a?.postalCodes) ? s(a?.postalCodes[0]) : ''
  return {
    name, ico, dic: '',
    street, postal_code: postal.replace(/^(\d{3})(\d{2})$/, '$1 $2'), city,
    country: s(a?.country?.value) || 'Slovenská republika',
  }
}

/** CZ ARES: https://ares.gov.cz/ekonomicke-subjekty-v-be/rest/ekonomicke-subjekty/{ico} */
export function parseAres(json: unknown, ico: string): CompanyHit | null {
  const j = json as Record<string, unknown> | null
  const name = s(j?.obchodniJmeno)
  if (!name) return null
  const a = (j?.sidlo ?? {}) as Record<string, unknown>
  const dom = s(a.cisloDomovni)
  const orient = s(a.cisloOrientacni) + s(a.cisloOrientacniPismeno)
  const number = dom && orient ? `${dom}/${orient}` : dom || orient
  const city = s(a.nazevObce)
  const streetName = s(a.nazevUlice) || s(a.nazevCastiObce) || city
  const psc = s(a.psc)
  return {
    name, ico, dic: s(j?.dic),
    street: [streetName, number].filter(Boolean).join(' '),
    postal_code: psc.replace(/^(\d{3})(\d{2})$/, '$1 $2'), city,
    country: s(a.nazevStatu) || 'Česká republika',
  }
}

// ── Company search by name (2026-12-26) ─────────────────────────────────────
const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** SK RPO name search (?fullName=…&onlyActive=true): companies whose CURRENT name has the words
 *  (the register also matches old names), at most `max`. */
export function parseRpoList(json: unknown, query: string, max = 8): CompanyHit[] {
  const results = (json as { results?: unknown[] } | null)?.results
  if (!Array.isArray(results)) return []
  const words = fold(query).split(/\s+/).filter(Boolean)
  const out: CompanyHit[] = []
  for (const r of results as Record<string, unknown>[]) {
    const ico = cleanIco(s(current<Dated & { value?: string }>(r.identifiers)?.value))
    if (!ico) continue
    const hit = parseRpo({ results: [r] }, ico)
    if (!hit || !words.every((w) => fold(hit.name).includes(w))) continue
    out.push(hit)
    if (out.length >= max) break
  }
  return out
}

/** CZ ARES name search (POST …/ekonomicke-subjekty/vyhledat { obchodniJmeno }). */
export function parseAresList(json: unknown, max = 8): CompanyHit[] {
  const list = (json as { ekonomickeSubjekty?: unknown[] } | null)?.ekonomickeSubjekty
  if (!Array.isArray(list)) return []
  const out: CompanyHit[] = []
  for (const e of list as Record<string, unknown>[]) {
    const ico = cleanIco(s(e.ico))
    const hit = ico ? parseAres(e, ico) : null
    if (hit) out.push(hit)
    if (out.length >= max) break
  }
  return out
}

// ── Country from the phone number ────────────────────────────────────────────
const PREFIXES: [string, string][] = [
  ['421', 'SK'], ['420', 'CZ'], ['43', 'AT'], ['49', 'DE'], ['48', 'PL'], ['36', 'HU'], ['380', 'UA'],
  ['44', 'GB'], ['353', 'IE'], ['33', 'FR'], ['39', 'IT'], ['34', 'ES'], ['351', 'PT'], ['31', 'NL'],
  ['32', 'BE'], ['41', 'CH'], ['45', 'DK'], ['46', 'SE'], ['47', 'NO'], ['358', 'FI'], ['386', 'SI'],
  ['385', 'HR'], ['40', 'RO'], ['359', 'BG'], ['370', 'LT'], ['371', 'LV'], ['372', 'EE'], ['30', 'GR'],
  ['352', 'LU'], ['1', 'US'],
]

/** "+421 900 123 456" → 'SK' ('' when unknown). Longest prefix wins. */
export function countryFromPhone(phone: string): string {
  const d = s(phone).replace(/[^\d+]/g, '').replace(/^00/, '+')
  if (!d.startsWith('+')) return ''
  const digits = d.slice(1)
  let best = ''
  let len = 0
  for (const [p, cc] of PREFIXES) if (digits.startsWith(p) && p.length > len) { best = cc; len = p.length }
  return best
}

/** 'SK' → "Slovensko" in the given language (the code itself when the browser can't name it). */
export function countryName(code: string, locale: string): string {
  if (!code) return ''
  try { return new Intl.DisplayNames([locale], { type: 'region' }).of(code) ?? code } catch { return code }
}
