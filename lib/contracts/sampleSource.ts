import type { SupabaseClient } from '@supabase/supabase-js'
import { sampleContractSource, type ContractSource } from './fields'

// A made-up booking for previewing a contract template, filled with the company's own contract
// defaults (pickup place and times) and extra codes, so {{extra.CODE…}} show filled in.
// Used by the template preview and the lawyer review pack. Reads with the caller's session,
// scoped by company id.
export async function companySampleSource(supabase: SupabaseClient, companyId: string, locale: string): Promise<ContractSource> {
  const { data: settings } = await supabase
    .from('company_settings')
    .select('company_timezone, contract_pickup_place, contract_pickup_time, contract_return_time')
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
  if (settings?.contract_pickup_place) src.defaults.pickupPlace = settings.contract_pickup_place
  if (settings?.contract_pickup_time) src.defaults.pickupTime = settings.contract_pickup_time
  if (settings?.contract_return_time) src.defaults.returnTime = settings.contract_return_time
  return src
}
