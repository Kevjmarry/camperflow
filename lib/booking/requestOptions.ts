import type { I18n } from '@/lib/booking/pricing'

// Booking system PR 5: what the widget's request form gets from get_widget_request_options()
// (migration 098). NULL from the function = the company doesn't take booking requests.

export interface RequestOptionExtra {
  catalog_extra_id: string
  name: string | null
  name_i18n: I18n | null
  max_quantity: number
  disabled_for: string[]
}

export interface RequestOptionPackage {
  id: string
  name_i18n: I18n | null
  description_i18n: I18n | null
  disabled_for: string[]
  items: { catalog_extra_id: string; quantity: number }[]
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
  /** Added by the widget page; null/absent = no terms published, no checkbox. */
  terms?: RequestTerms | null
  /** Added by the widget page: a valid returning-guest offer (migration 125), sent with the request. */
  rebook?: { code: string; percent: number } | null
}
