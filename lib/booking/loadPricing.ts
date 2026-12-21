import type { SupabaseClient } from '@supabase/supabase-js'
import type { PricingData, PriceUnit } from '@/lib/booking/pricing'

// Booking system PR 6: the company's full price list for staff (the Requests page), read
// under the staff user's RLS. Same shape as get_widget_pricing() so the shared calculator
// gives staff the same numbers guests see — but it works whether or not the widget shows prices.

export async function loadPricingData(supabase: SupabaseClient, companyId: string): Promise<PricingData | null> {
  const [settings, seasons, rates, charges, overrides, items] = await Promise.all([
    supabase.from('company_settings').select('booking_price_unit, booking_currency, mileage_km_per_day, mileage_extra_km_price, company_timezone').eq('id', companyId).maybeSingle(),
    // Migration 141: one season entry per date range (same season id), as get_widget_pricing sends.
    supabase.from('rate_season_ranges').select('start_date, end_date, rate_seasons ( id, min_nights )').eq('company_id', companyId),
    supabase.from('vehicle_rates').select('vehicle_id, season_id, price, min_nights, km_per_day, km_unlimited').eq('company_id', companyId),
    supabase.from('booking_charges')
      .select('id, kind, catalog_extra_id, name_i18n, description_i18n, calc, amount, max_quantity, active, per_person, vat_rate, min_amount, max_amount, min_nights, max_nights, free_from_nights, rule_trigger, unlimited_km, season_ids')
      .eq('company_id', companyId).eq('active', true).order('sort_order'),
    supabase.from('booking_charge_overrides').select('charge_id, vehicle_id, disabled, amount').eq('company_id', companyId),
    supabase.from('booking_package_items').select('package_id, catalog_extra_id, quantity, included_units, extension_amount, per_person, optional').eq('company_id', companyId),
  ])
  if (settings.error || !settings.data) return null
  return {
    unit: (settings.data.booking_price_unit ?? 'night') as PriceUnit,
    currency: settings.data.booking_currency ?? 'EUR',
    seasons: (seasons.data ?? []).flatMap((r) => {
      const s = (Array.isArray(r.rate_seasons) ? r.rate_seasons[0] : r.rate_seasons) as { id: string; min_nights: number | null } | null
      return s ? [{ id: s.id, start_date: r.start_date as string, end_date: r.end_date as string, min_nights: s.min_nights }] : []
    }),
    rates: (rates.data ?? []).map((r) => ({ ...r, price: Number(r.price) })),
    charges: (charges.data ?? []).map((c) => ({
      ...c, amount: Number(c.amount),
      min_amount: c.min_amount == null ? null : Number(c.min_amount),
      max_amount: c.max_amount == null ? null : Number(c.max_amount),
    })),
    overrides: (overrides.data ?? []).map((o) => ({ ...o, amount: o.amount == null ? null : Number(o.amount) })),
    package_items: (items.data ?? []).map((i) => ({ ...i, extension_amount: i.extension_amount == null ? null : Number(i.extension_amount) })),
    // Migration 192: the company's km default and time zone (public holidays).
    rules: {
      km_per_day: settings.data.mileage_km_per_day ?? null,
      extra_km_price: settings.data.mileage_extra_km_price == null ? null : Number(settings.data.mileage_extra_km_price),
      timezone: settings.data.company_timezone ?? null,
    },
  } as PricingData
}
