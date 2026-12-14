// Epic setup items 30–31 (Kevin 2026-12-13): guest texts come PRELOADED for every company (editable)
// and use live placeholders, so a later change of e.g. the pickup time flows through to guests.
// - Staff (Guest information page) see the suggested text when a field is still empty.
// - Guest pages fill the placeholders from the company's settings; a line whose placeholder has
//   no value yet is left out (never "[x]" or "{pickup_time}" in front of a guest).

export const GUEST_TEXT_FIELDS = ['before_arrival_info', 'pickup_info', 'important_before_pickup', 'before_return_info', 'return_info', 'bring_items'] as const
export type GuestTextField = typeof GUEST_TEXT_FIELDS[number]
export const PLACEHOLDERS = ['pickup_time', 'return_time', 'address', 'map_link', 'phone', 'licence_years', 'deposit', 'deposit_return'] as const
export type Placeholder = typeof PLACEHOLDERS[number]
type Lang = 'en' | 'de' | 'sk' | 'pl' | 'cs'

const T: Record<Lang, Record<GuestTextField, string>> = {
  en: {
    before_arrival_info: 'Bring your driving licence (held for at least {licence_years} years) and ID for every driver.\nThe deposit of {deposit} is paid at pickup.\nPlan about 45 minutes for the handover.',
    pickup_info: 'Pickup from {pickup_time}.\n{address}\n{map_link}\nCall us if you are running late: {phone}',
    important_before_pickup: 'Check the van with us and photograph any existing damage.\nAsk us to show you gas, water, electrics and the toilet.\nThe tank is full at pickup.',
    before_return_info: 'Empty the toilet cassette and the grey water.\nFill the fuel tank.\nTake all your belongings with you.',
    return_info: 'Return by {return_time}.\n{address}\nIf everything is in order, the deposit is returned within {deposit_return}.',
    bring_items: 'Driving licence and ID for every driver\nBank card for the deposit\nBedding and towels (if not included)\nToiletries\nPhone charger (12 V / USB)\nCamping chairs (if not included)',
  },
  de: {
    before_arrival_info: 'Bringen Sie für jeden Fahrer den Führerschein (seit mindestens {licence_years} Jahren) und einen Ausweis mit.\nDie Kaution von {deposit} wird bei der Abholung bezahlt.\nPlanen Sie etwa 45 Minuten für die Übergabe ein.',
    pickup_info: 'Abholung ab {pickup_time}.\n{address}\n{map_link}\nRufen Sie uns an, wenn Sie sich verspäten: {phone}',
    important_before_pickup: 'Prüfen Sie das Fahrzeug mit uns und fotografieren Sie vorhandene Schäden.\nLassen Sie sich Gas, Wasser, Strom und Toilette zeigen.\nDer Tank ist bei der Abholung voll.',
    before_return_info: 'Toilettenkassette und Grauwasser leeren.\nVolltanken.\nAlle persönlichen Sachen mitnehmen.',
    return_info: 'Rückgabe bis {return_time}.\n{address}\nIst alles in Ordnung, erhalten Sie die Kaution innerhalb von {deposit_return} zurück.',
    bring_items: 'Führerschein und Ausweis für jeden Fahrer\nBankkarte für die Kaution\nBettwäsche und Handtücher (falls nicht inklusive)\nToilettenartikel\nHandy-Ladegerät (12 V / USB)\nCampingstühle (falls nicht inklusive)',
  },
  sk: {
    before_arrival_info: 'Prineste vodičský preukaz (aspoň {licence_years} roky) a doklad totožnosti každého vodiča.\nKaucia {deposit} sa platí pri vyzdvihnutí.\nNa odovzdanie si vyhraďte asi 45 minút.',
    pickup_info: 'Vyzdvihnutie od {pickup_time}.\n{address}\n{map_link}\nAk meškáte, zavolajte nám: {phone}',
    important_before_pickup: 'Skontrolujte s nami vozidlo a odfoťte existujúce poškodenia.\nNechajte si ukázať plyn, vodu, elektrinu a toaletu.\nNádrž je pri vyzdvihnutí plná.',
    before_return_info: 'Vyprázdnite kazetu toalety a odpadovú vodu.\nNatankujte plnú nádrž.\nVezmite si všetky svoje veci.',
    return_info: 'Vrátenie do {return_time}.\n{address}\nAk je všetko v poriadku, kauciu vrátime do {deposit_return}.',
    bring_items: 'Vodičský preukaz a doklad totožnosti každého vodiča\nPlatobná karta na kauciu\nPosteľná bielizeň a uteráky (ak nie sú v cene)\nHygienické potreby\nNabíjačka telefónu (12 V / USB)\nKempingové stoličky (ak nie sú v cene)',
  },
  cs: {
    before_arrival_info: 'Přineste řidičský průkaz (alespoň {licence_years} roky) a doklad totožnosti každého řidiče.\nKauce {deposit} se platí při vyzvednutí.\nNa předání si vyhraďte asi 45 minut.',
    pickup_info: 'Vyzvednutí od {pickup_time}.\n{address}\n{map_link}\nPokud máte zpoždění, zavolejte nám: {phone}',
    important_before_pickup: 'Zkontrolujte s námi vozidlo a vyfoťte stávající poškození.\nNechte si ukázat plyn, vodu, elektřinu a toaletu.\nNádrž je při vyzvednutí plná.',
    before_return_info: 'Vyprázdněte kazetu toalety a odpadní vodu.\nNatankujte plnou nádrž.\nVezměte si všechny své věci.',
    return_info: 'Vrácení do {return_time}.\n{address}\nPokud je vše v pořádku, kauci vrátíme do {deposit_return}.',
    bring_items: 'Řidičský průkaz a doklad totožnosti každého řidiče\nPlatební karta na kauci\nLůžkoviny a ručníky (pokud nejsou v ceně)\nHygienické potřeby\nNabíječka telefonu (12 V / USB)\nKempinkové židle (pokud nejsou v ceně)',
  },
  pl: {
    before_arrival_info: 'Zabierz prawo jazdy (od co najmniej {licence_years} lat) i dokument tożsamości każdego kierowcy.\nKaucję {deposit} płacisz przy odbiorze.\nNa przekazanie zarezerwuj około 45 minut.',
    pickup_info: 'Odbiór od {pickup_time}.\n{address}\n{map_link}\nJeśli się spóźniasz, zadzwoń: {phone}',
    important_before_pickup: 'Sprawdź z nami pojazd i sfotografuj istniejące uszkodzenia.\nPoproś o pokazanie gazu, wody, prądu i toalety.\nBak jest pełny przy odbiorze.',
    before_return_info: 'Opróżnij kasetę toalety i szarą wodę.\nZatankuj do pełna.\nZabierz wszystkie swoje rzeczy.',
    return_info: 'Zwrot do {return_time}.\n{address}\nJeśli wszystko jest w porządku, kaucję zwrócimy w ciągu {deposit_return}.',
    bring_items: 'Prawo jazdy i dokument tożsamości każdego kierowcy\nKarta płatnicza na kaucję\nPościel i ręczniki (jeśli nie są w cenie)\nKosmetyki\nŁadowarka do telefonu (12 V / USB)\nKrzesła kempingowe (jeśli nie są w cenie)',
  },
}

const DAYS: Record<Lang, (n: number, working: boolean) => string> = {
  en: (n, w) => `${n} ${w ? 'working ' : ''}day${n === 1 ? '' : 's'}`,
  de: (n, w) => `${n} ${w ? (n === 1 ? 'Werktag' : 'Werktagen') : (n === 1 ? 'Tag' : 'Tagen')}`,
  sk: (n, w) => `${n} ${w ? (n === 1 ? 'pracovného dňa' : 'pracovných dní') : (n === 1 ? 'dňa' : 'dní')}`,
  cs: (n, w) => `${n} ${w ? (n === 1 ? 'pracovního dne' : 'pracovních dnů') : (n === 1 ? 'dne' : 'dnů')}`,
  pl: (n, w) => `${n} ${w ? (n === 1 ? 'dnia roboczego' : 'dni roboczych') : (n === 1 ? 'dnia' : 'dni')}`,
}

const lang = (l: string): Lang => (['en', 'de', 'sk', 'pl', 'cs'].includes(l.toLowerCase()) ? (l.toLowerCase() as Lang) : 'en')

/** The suggested text for a field in a language (placeholders still in it). */
export function defaultGuestText(field: GuestTextField, language: string): string {
  return T[lang(language)][field]
}

export interface GuestTextSource {
  pickup_time?: string | null
  dropoff_time?: string | null
  address?: string | null
  map_link?: string | null
  phone?: string | null
  driver_min_licence_years?: number | null
  deposit_amount?: number | string | null
  booking_currency?: string | null
  deposit_return_days?: number | null
  deposit_return_working_days?: boolean | null
}

/** Placeholder values from the company's settings; missing ones are left out. */
export function guestTextValues(src: GuestTextSource, language: string): Partial<Record<Placeholder, string>> {
  const out: Partial<Record<Placeholder, string>> = {}
  const hhmm = (t?: string | null) => (t ? t.slice(0, 5) : '')
  if (hhmm(src.pickup_time)) out.pickup_time = hhmm(src.pickup_time)
  if (hhmm(src.dropoff_time)) out.return_time = hhmm(src.dropoff_time)
  if (src.address?.trim()) out.address = src.address.trim()
  if (src.map_link?.trim()) out.map_link = src.map_link.trim()
  if (src.phone?.trim()) out.phone = src.phone.trim()
  if (src.driver_min_licence_years != null) out.licence_years = String(src.driver_min_licence_years)
  const dep = src.deposit_amount == null || src.deposit_amount === '' ? null : Number(src.deposit_amount)
  if (dep != null && Number.isFinite(dep) && dep > 0) {
    try {
      out.deposit = new Intl.NumberFormat(lang(language), { style: 'currency', currency: src.booking_currency || 'EUR', maximumFractionDigits: 0 }).format(dep)
    } catch { out.deposit = `${dep} ${src.booking_currency || 'EUR'}` }
  }
  if (src.deposit_return_days != null) out.deposit_return = DAYS[lang(language)](src.deposit_return_days, src.deposit_return_working_days !== false)
  return out
}

/** Fills {placeholders}; a line with a placeholder that has no value is dropped. Unknown {words} stay as typed. */
export function fillGuestText(text: string | null | undefined, values: Partial<Record<Placeholder, string>>): string {
  if (!text) return ''
  return text.split('\n').flatMap((line) => {
    let missing = false
    const filled = line.replace(/\{([a-z_]+)\}/g, (all, key: string) => {
      if (!(PLACEHOLDERS as readonly string[]).includes(key)) return all
      const v = values[key as Placeholder]
      if (!v) { missing = true; return '' }
      return v
    })
    return missing ? [] : [filled]
  }).join('\n')
}
