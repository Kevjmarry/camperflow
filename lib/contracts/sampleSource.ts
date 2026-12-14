import type { SupabaseClient } from '@supabase/supabase-js'
import { sampleContractSource, type ContractSource } from './fields'

// A made-up booking for previewing a contract template, filled with the company's own contract
// defaults (pickup place and times) and extra codes, so {{extra.CODE…}} show filled in.
// Used by the template preview and the lawyer review pack. Reads with the caller's session,
// scoped by company id.
export async function companySampleSource(supabase: SupabaseClient, companyId: string, locale: string): Promise<ContractSource> {
  const { data: settings } = await supabase
    .from('company_settings')
    .select('company_timezone, contract_pickup_place, pickup_time, dropoff_time, booking_price_unit')
    .eq('id', companyId)
    .maybeSingle()
  let timeZone = settings?.company_timezone || 'UTC'
  try { new Intl.DateTimeFormat('en', { timeZone }) } catch { timeZone = 'UTC' }

  const { data: charges } = await supabase
    .from('booking_charges').select('contract_code, kind, name_i18n, catalog_extra_id, calc, amount')
    .eq('company_id', companyId).not('contract_code', 'is', null)
  const own = (charges ?? []).map((c) => ({
    code: c.contract_code as string,
    kind: c.kind as 'fee' | 'extra' | 'package',
    name: (c.name_i18n as Record<string, string> | null)?.[locale] || (c.name_i18n as Record<string, string> | null)?.en || c.catalog_extra_id || c.contract_code,
    amount: c.calc === 'percent' ? 0 : Number(c.amount) * (c.calc === 'per_unit' ? 12 : 1),
  }))
  const src = sampleContractSource(locale, timeZone, { charges: own })
  // The preview shows the company's own details (Company page) where it has them.
  const { data: company } = await supabase
    .from('companies').select('name, address, email, registration_id, vat_id').eq('id', companyId).maybeSingle()
  if (company) {
    const keep = (v: string | null | undefined, fallback: string | null | undefined) => (v && v.trim() ? v : fallback ?? null)
    src.company = {
      name: keep(company.name, src.company?.name), address: keep(company.address, src.company?.address),
      email: keep(company.email, src.company?.email), registration_id: keep(company.registration_id, src.company?.registration_id),
      vat_id: keep(company.vat_id, src.company?.vat_id),
    }
  }
  if (settings?.contract_pickup_place) src.defaults.pickupPlace = settings.contract_pickup_place
  src.priceUnit = settings?.booking_price_unit === 'day' ? 'day' : 'night'
  // A real contract prints the booking's own times; the sample uses the company's default times.
  if (settings?.pickup_time) src.defaults.pickupTime = settings.pickup_time
  if (settings?.dropoff_time) src.defaults.returnTime = settings.dropoff_time
  return src
}
