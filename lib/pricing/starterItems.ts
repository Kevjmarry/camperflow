import type { SupabaseClient } from '@supabase/supabase-js'
import type { Locale } from '@/i18n'

// Starter list of fees, included items and extras (Kevin 2026-12-15), like the default checklists:
// what most camper rental companies have, in all 5 languages, without prices. New companies get it
// at sign-up; existing companies pick from it on Pricing → Extras & fees ("Add the usual items").
// Every item is an ordinary row afterwards: edit, price or delete it like one typed in by hand.
//   * fee      → booking_charges kind 'fee', switched off at 0 until the company types a price
//   * included → extras row + a free booking_charges row (shown as included at no charge)
//   * extra    → extras row only, in "Needs a price" (not offered to guests until priced)
// Extras get the id "starter-<key>", so the same item is never added twice.

export type StarterGroup = 'fee' | 'included' | 'extra'
type ItemType = 'counted' | 'consumable' | 'service'

export type StarterItem = {
  key: string
  group: StarterGroup
  itemType: ItemType
  name: Record<Locale, string>
}

const n = (en: string, de: string, sk: string, cs: string, pl: string): Record<Locale, string> => ({ en, de, sk, cs, pl })

export const STARTER_ITEMS: StarterItem[] = [
  // 1. Every booking (fees)
  { key: 'prep_fee', group: 'fee', itemType: 'service', name: n('Preparation fee', 'Bereitstellungsgebühr', 'Poplatok za prípravu vozidla', 'Poplatek za přípravu vozu', 'Opłata za przygotowanie pojazdu') },
  { key: 'cleaning_fee', group: 'fee', itemType: 'service', name: n('Cleaning fee', 'Reinigungsgebühr', 'Poplatok za upratovanie', 'Poplatek za úklid', 'Opłata za sprzątanie') },
  // 2. Included free
  { key: 'kitchen', group: 'included', itemType: 'counted', name: n('Kitchen equipment', 'Küchenausstattung', 'Kuchynské vybavenie', 'Kuchyňské vybavení', 'Wyposażenie kuchni') },
  { key: 'table_chairs', group: 'included', itemType: 'counted', name: n('Camping table & chairs', 'Campingtisch und -stühle', 'Kempingový stôl a stoličky', 'Kempinkový stůl a židle', 'Stół i krzesła kempingowe') },
  { key: 'gas_bottle', group: 'included', itemType: 'consumable', name: n('Gas bottle', 'Gasflasche', 'Plynová fľaša', 'Plynová láhev', 'Butla gazowa') },
  { key: 'hookup_cable', group: 'included', itemType: 'counted', name: n('Hook-up cable & adapters', 'Stromkabel und Adapter', 'Prípojný kábel a adaptéry', 'Přípojný kabel a adaptéry', 'Przewód zasilający i adaptery') },
  { key: 'water_hose', group: 'included', itemType: 'counted', name: n('Water hose', 'Wasserschlauch', 'Hadica na vodu', 'Hadice na vodu', 'Wąż do wody') },
  { key: 'ramps', group: 'included', itemType: 'counted', name: n('Levelling ramps', 'Auffahrkeile', 'Vyrovnávacie kliny', 'Vyrovnávací klíny', 'Kliny poziomujące') },
  { key: 'toilet_chemicals', group: 'included', itemType: 'consumable', name: n('Toilet chemicals', 'Toilettenchemie', 'Chémia do toalety', 'Chemie do toalety', 'Chemia do toalety') },
  { key: 'vignette', group: 'included', itemType: 'service', name: n('Motorway vignette', 'Autobahnvignette', 'Diaľničná známka', 'Dálniční známka', 'Winieta autostradowa') },
  { key: 'roadside', group: 'included', itemType: 'service', name: n('Roadside assistance', 'Pannenhilfe', 'Asistenčná služba', 'Asistenční služba', 'Assistance drogowe') },
  { key: 'basic_insurance', group: 'included', itemType: 'service', name: n('Basic insurance', 'Basisversicherung', 'Základné poistenie', 'Základní pojištění', 'Ubezpieczenie podstawowe') },
  // 3. Guests can add (no price yet)
  { key: 'bedding', group: 'extra', itemType: 'counted', name: n('Bedding set', 'Bettwäsche-Set', 'Súprava posteľnej bielizne', 'Sada ložního prádla', 'Komplet pościeli') },
  { key: 'towels', group: 'extra', itemType: 'counted', name: n('Towel set', 'Handtuch-Set', 'Súprava uterákov', 'Sada ručníků', 'Komplet ręczników') },
  { key: 'bike_rack', group: 'extra', itemType: 'counted', name: n('Bike rack', 'Fahrradträger', 'Nosič bicyklov', 'Nosič kol', 'Bagażnik rowerowy') },
  { key: 'extra_driver', group: 'extra', itemType: 'service', name: n('Extra driver', 'Zusätzlicher Fahrer', 'Ďalší vodič', 'Další řidič', 'Dodatkowy kierowca') },
  { key: 'pet', group: 'extra', itemType: 'service', name: n('Pet', 'Haustier', 'Domáce zviera', 'Domácí mazlíček', 'Zwierzę domowe') },
  { key: 'child_seat', group: 'extra', itemType: 'counted', name: n('Child seat', 'Kindersitz', 'Detská autosedačka', 'Dětská autosedačka', 'Fotelik dziecięcy') },
  { key: 'final_cleaning', group: 'extra', itemType: 'service', name: n('Final cleaning', 'Endreinigung', 'Záverečné upratovanie', 'Závěrečný úklid', 'Sprzątanie końcowe') },
  { key: 'toilet_emptying', group: 'extra', itemType: 'service', name: n('Toilet emptying', 'Toilettenentleerung', 'Vyprázdnenie toalety', 'Vyprázdnění toalety', 'Opróżnienie toalety') },
  { key: 'extra_gas', group: 'extra', itemType: 'consumable', name: n('Extra gas bottle', 'Zusätzliche Gasflasche', 'Ďalšia plynová fľaša', 'Další plynová láhev', 'Dodatkowa butla gazowa') },
  { key: 'grill', group: 'extra', itemType: 'counted', name: n('Barbecue grill', 'Grill', 'Gril', 'Gril', 'Grill') },
  { key: 'snow_chains', group: 'extra', itemType: 'counted', name: n('Snow chains', 'Schneeketten', 'Snehové reťaze', 'Sněhové řetězy', 'Łańcuchy śniegowe') },
  { key: 'early_pickup', group: 'extra', itemType: 'service', name: n('Early pickup', 'Frühe Abholung', 'Skoršie prevzatie', 'Dřívější převzetí', 'Wcześniejszy odbiór') },
  { key: 'late_return', group: 'extra', itemType: 'service', name: n('Late return', 'Späte Rückgabe', 'Neskoršie vrátenie', 'Pozdější vrácení', 'Późniejszy zwrot') },
  { key: 'excess_reduction', group: 'extra', itemType: 'service', name: n('Excess reduction', 'Selbstbeteiligungsreduzierung', 'Zníženie spoluúčasti', 'Snížení spoluúčasti', 'Zmniejszenie udziału własnego') },
  { key: 'travel_abroad', group: 'extra', itemType: 'service', name: n('Travel abroad', 'Auslandsfahrt', 'Cesta do zahraničia', 'Cesta do zahraničí', 'Wyjazd za granicę') },
  { key: 'delivery', group: 'extra', itemType: 'service', name: n('Delivery & collection', 'Zustellung und Abholung', 'Pristavenie a vyzdvihnutie', 'Přistavení a vyzvednutí', 'Podstawienie i odbiór') },
]

export const starterExtraId = (key: string) => `starter-${key}`

const norm = (s: string) => s.trim().toLowerCase()

/** Every name the company already uses (fees, extras; any language), to hide starter items it has. */
export type ExistingNames = { extraIds: Set<string>; names: Set<string> }

export async function loadExistingNames(supabase: SupabaseClient, companyId: string): Promise<ExistingNames | null> {
  const [ex, ch] = await Promise.all([
    supabase.from('extras').select('id, name, name_i18n').eq('company_id', companyId),
    supabase.from('booking_charges').select('name_i18n').eq('company_id', companyId).eq('kind', 'fee'),
  ])
  if (ex.error || ch.error) return null
  const names = new Set<string>()
  const add = (s: unknown) => { if (typeof s === 'string' && s.trim()) names.add(norm(s)) }
  for (const r of ex.data ?? []) { add(r.name); Object.values((r.name_i18n ?? {}) as Record<string, unknown>).forEach(add) }
  for (const r of ch.data ?? []) Object.values((r.name_i18n ?? {}) as Record<string, unknown>).forEach(add)
  return { extraIds: new Set((ex.data ?? []).map((r) => r.id as string)), names }
}

/** The company already has this item: same starter id, or the same name in any language. */
export function alreadyHas(item: StarterItem, existing: ExistingNames): boolean {
  if (item.group !== 'fee' && existing.extraIds.has(starterExtraId(item.key))) return true
  return Object.values(item.name).some((s) => existing.names.has(norm(s)))
}

/**
 * Adds the chosen starter items for one company (scoped by company_id; RLS applies with a staff
 * client). Items the company already has are skipped. Returns how many were added.
 */
export async function addStarterItems(supabase: SupabaseClient, companyId: string, keys?: string[]): Promise<{ added: number; error: string | null }> {
  const existing = await loadExistingNames(supabase, companyId)
  if (!existing) return { added: 0, error: 'load_failed' }
  const chosen = STARTER_ITEMS.filter((i) => (!keys || keys.includes(i.key)) && !alreadyHas(i, existing))
  if (!chosen.length) return { added: 0, error: null }

  const [{ data: lastExtra }, { data: lastCharge }] = await Promise.all([
    supabase.from('extras').select('sort_order').eq('company_id', companyId).order('sort_order', { ascending: false }).limit(1).maybeSingle(),
    supabase.from('booking_charges').select('sort_order').eq('company_id', companyId).order('sort_order', { ascending: false }).limit(1).maybeSingle(),
  ])
  let extraOrder = Number(lastExtra?.sort_order ?? -1) + 1
  let chargeOrder = Number(lastCharge?.sort_order ?? -1) + 1

  const extras = chosen.filter((i) => i.group !== 'fee')
  let addedIds: string[] = []
  if (extras.length) {
    const { data, error } = await supabase.from('extras').upsert(extras.map((i) => ({
      id: starterExtraId(i.key), company_id: companyId, name: i.name.en, name_i18n: i.name,
      item_type: i.itemType, on_checklist: i.itemType !== 'service', selectable_by: 'both', active: true,
      sort_order: extraOrder++,
    })), { onConflict: 'company_id,id', ignoreDuplicates: true }).select('id')
    if (error) return { added: 0, error: error.message }
    addedIds = (data ?? []).map((r) => r.id as string)
  }

  const charges = [
    // Included: free, offered at once (shown to guests as included at no charge).
    ...extras.filter((i) => i.group === 'included' && addedIds.includes(starterExtraId(i.key))).map((i) => ({
      company_id: companyId, kind: 'extra', catalog_extra_id: starterExtraId(i.key), name_i18n: null,
      calc: 'free', amount: 0, max_quantity: 1, active: true, sort_order: chargeOrder++,
    })),
    // Fees: switched off at 0 until the company types a price.
    ...chosen.filter((i) => i.group === 'fee').map((i) => ({
      company_id: companyId, kind: 'fee', catalog_extra_id: null, name_i18n: i.name,
      calc: 'per_booking', amount: 0, max_quantity: 1, active: false, sort_order: chargeOrder++,
    })),
  ]
  if (charges.length) {
    const { error } = await supabase.from('booking_charges').insert(charges)
    if (error) return { added: addedIds.length, error: error.message }
  }
  return { added: addedIds.length + chosen.filter((i) => i.group === 'fee').length, error: null }
}
