import type { InstantConfig } from './instant'
import type { I18n } from '@/lib/booking/pricing'

// Booking system PR 5: what the widget's request form gets from get_widget_request_options()
// (migration 098). NULL from the function = the company doesn't take booking requests.

/** Migration 212: one gallery photo (path in the public extra-photos bucket) with its caption. */
export interface GalleryPhoto {
  path: string
  caption_i18n?: I18n | null
}

export interface RequestOptionExtra {
  catalog_extra_id: string
  name: string | null
  name_i18n: I18n | null
  max_quantity: number
  disabled_for: string[]
  // Migration 112 (absent before it is applied):
  description_i18n?: I18n | null
  category_id?: string | null
  item_type?: string
  required?: boolean
  default_selected?: boolean
  per_person?: boolean
  // Migration 119: photo (path in the public extra-photos bucket) and rules.
  photo_path?: string | null
  requires?: string[]
  excludes?: string[]
  needs_approval?: boolean
  /** Migration 212: up to 8 more photos (photo_path stays the cover). */
  gallery?: GalleryPhoto[]
}

export interface RequestOptionCategory {
  id: string
  name_i18n: I18n | null
}

export interface RequestOptionPackageItem {
  catalog_extra_id: string
  quantity: number
  included_units?: number | null
  extension_amount?: number | null
  per_person?: boolean
  optional?: boolean
}

export interface RequestOptionPackage {
  id: string
  name_i18n: I18n | null
  description_i18n: I18n | null
  disabled_for: string[]
  items: RequestOptionPackageItem[]
  /** Migration 208: the package's photo (path in the public extra-photos bucket). */
  photo_path?: string | null
  /** Migration 212: up to 8 more photos. */
  gallery?: GalleryPhoto[]
}

export interface RequestHeldDates {
  vehicle_id: string
  pickup_date: string
  return_date: string
}

/** The company's current T&C for the guest's language (migration 105, get_widget_terms). */
export interface RequestTerms {
  id: string
  version: number
  locale: string
  title: string
  storage_path: string
}

export interface RequestOptions {
  extras: RequestOptionExtra[]
  packages: RequestOptionPackage[]
  held: RequestHeldDates[]
  /** Migration 112: the company's extra categories, and seats per vehicle id (where known). */
  categories?: RequestOptionCategory[]
  seats?: Record<string, number>
  /** Migration 119: names of the extras the rules mention (also ones guests can't pick). */
  rule_names?: Record<string, { name: string | null; name_i18n: I18n | null; photo_path?: string | null }>
  /** Added by the widget page; null/absent = no terms published, no checkbox. */
  terms?: RequestTerms | null
  /** Added by the widget page (migration 198): the company's privacy-policy link for the guest's language. */
  privacy_url?: string | null
  /** Added by the widget page: a valid returning-guest offer (migration 125), sent with the request. */
  rebook?: { code: string; percent: number } | null
  /** Added by the widget page: "late bookings pay in full" days (company_settings.final_payment_urgent_days). */
  pay_in_full_days?: number | null
  /** Gift vouchers in the widget (migration 182): show the voucher code field. */
  vouchers?: boolean
  /** Added by the widget page: a valid personal short-stay link (migration 213). Its van and dates
   *  are fixed, the minimum stay does not apply, unitPrice (if set) replaces the nightly prices. */
  stayOffer?: { token: string; vehicleId: string; pickupDate: string; returnDate: string; unitPrice: number | null } | null
  /** Instant booking (migration 189): "Book now" with a deposit; absent = requests only. */
  instant?: InstantConfig | null
}
