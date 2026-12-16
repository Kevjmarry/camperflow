// Deposit by guest country (migration 192): the renter's check-in country is free text ("Slovensko",
// "Germany", "DE"…). This turns the common European ones into ISO codes; anything else stays
// unknown (null), and an unknown country gets the normal deposit.

const NAMES: Record<string, string[]> = {
  SK: ['sk', 'svk', 'slovakia', 'slovensko', 'slovenská republika', 'slowakei', 'słowacja', 'slovenska republika'],
  CZ: ['cz', 'cze', 'czechia', 'czech republic', 'česko', 'cesko', 'česká republika', 'ceska republika', 'tschechien', 'czechy', 'čechy'],
  AT: ['at', 'aut', 'austria', 'rakúsko', 'rakousko', 'österreich', 'osterreich', 'austria'],
  DE: ['de', 'deu', 'germany', 'nemecko', 'německo', 'deutschland', 'niemcy'],
  PL: ['pl', 'pol', 'poland', 'poľsko', 'polsko', 'polen', 'polska'],
  HU: ['hu', 'hun', 'hungary', 'maďarsko', 'madarsko', 'maďarsko', 'ungarn', 'węgry', 'magyarország'],
  SI: ['si', 'svn', 'slovenia', 'slovinsko', 'slowenien', 'słowenia'],
  HR: ['hr', 'hrv', 'croatia', 'chorvátsko', 'chorvatsko', 'kroatien', 'chorwacja'],
  IT: ['it', 'ita', 'italy', 'taliansko', 'itálie', 'italien', 'włochy', 'italia'],
  NL: ['nl', 'nld', 'netherlands', 'holandsko', 'nizozemsko', 'niederlande', 'holandia', 'nederland'],
  BE: ['be', 'bel', 'belgium', 'belgicko', 'belgie', 'belgien', 'belgia'],
  FR: ['fr', 'fra', 'france', 'francúzsko', 'francie', 'frankreich', 'francja'],
  CH: ['ch', 'che', 'switzerland', 'švajčiarsko', 'švýcarsko', 'schweiz', 'szwajcaria'],
  GB: ['gb', 'gbr', 'uk', 'united kingdom', 'great britain', 'england', 'veľká británia', 'velká británie', 'großbritannien', 'wielka brytania'],
  UA: ['ua', 'ukr', 'ukraine', 'ukrajina', 'ukraina'],
  US: ['us', 'usa', 'united states', 'spojené štáty', 'spojené státy', 'usa', 'vereinigte staaten', 'stany zjednoczone'],
};

const LOOKUP = new Map<string, string>();
for (const [code, names] of Object.entries(NAMES)) for (const n of names) LOOKUP.set(n, code);

/** ISO code for a free-text country, or null when it isn't recognised. */
export function countryCode(text: string | null | undefined): string | null {
  const v = (text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!v) return null;
  return LOOKUP.get(v) ?? null;
}

/**
 * The deposit for a renter: the foreign amount when the company set one and the renter's country
 * is known and outside the home list; otherwise the normal deposit. Never lower than the normal one.
 */
export function depositForCountry(normal: number | null, foreign: number | null, homeCountries: string[], renterCountry: string | null | undefined): number | null {
  if (foreign == null || !homeCountries.length) return normal;
  const code = countryCode(renterCountry);
  if (!code || homeCountries.includes(code)) return normal;
  return Math.max(normal ?? 0, foreign);
}
