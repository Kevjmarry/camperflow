// Online check-in (migration 106): the guest fills in renter and driver details from home,
// through their booking link. Staff check them at handover; the contract is filled from them.

export interface CheckinRenter {
  renter_type: 'individual' | 'company'
  full_name: string | null
  street?: string | null
  postal_code?: string | null
  city?: string | null
  country?: string | null
  date_of_birth?: string | null
  id_document_number?: string | null
  phone: string | null
  email: string | null
  company_name?: string | null
  company_ico?: string | null
  company_dic?: string | null
  company_ic_dph?: string | null
  represented_by?: string | null
  /** 153: "This number is on WhatsApp" — true / false / null (not answered). */
  phone_on_whatsapp?: boolean | null
}

export interface CheckinDriver {
  position?: number
  full_name: string
  licence_number: string | null
  date_of_birth?: string | null      // 113
  licence_issued_on?: string | null  // 113
  licence_categories?: string[] | null // 195; null = not given
}

/** What guest_get_checkin returns (null = wrong booking number or token). */
export interface CheckinData {
  enabled: boolean
  locked: boolean
  submitted_at: string | null
  renter: CheckinRenter
  drivers: CheckinDriver[]
  /** Driver eligibility (113): pickup time, company time zone and the limits that apply. */
  pickup_at?: string | null
  timezone?: string | null
  driver_rules?: { min_age: number | null; max_age: number | null; min_licence_years: number | null } | null
  /** 195: the licence the van needs, from its weight ('B' = no category question). */
  required_licence?: 'B' | 'C1' | 'C' | null
}

/** Path of the guest check-in page (the token is the booking's secret guest access token). */
export const checkinPath = (locale: string, bookingNumber: string, token: string) =>
  `/${locale}/guest/bookings/${encodeURIComponent(bookingNumber)}/checkin?token=${encodeURIComponent(token)}`

export const checkinUrl = (origin: string, locale: string, bookingNumber: string, token: string) =>
  `${origin.replace(/\/$/, '')}${checkinPath(locale, bookingNumber, token)}`

export const GUEST_LOCALES = ['en', 'de', 'sk', 'pl', 'cs'] as const
export const guestLocale = (v: unknown): string =>
  typeof v === 'string' && (GUEST_LOCALES as readonly string[]).includes(v.toLowerCase()) ? v.toLowerCase() : 'en'
