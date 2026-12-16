// Public holidays for the weekend/holiday pickup and return fee (migration 192). The country comes
// from the company's time zone; other time zones count weekends only. Pure functions, no I/O.
// Fixed dates are MM-DD; Easter-based days are offsets from Easter Sunday. Nationwide days only
// (no regional ones). SK: 1 Sep and 17 Nov are no longer days off (2025 change).

type Rules = { fixed: string[]; easter: number[] };

// Easter offsets: -2 Good Friday, 0 Easter Sunday, 1 Easter Monday, 39 Ascension, 49 Whit Sunday,
// 50 Whit Monday, 60 Corpus Christi.
const COUNTRIES: Record<string, Rules> = {
  SK: { fixed: ['01-01', '01-06', '05-01', '05-08', '07-05', '08-29', '09-15', '11-01', '12-24', '12-25', '12-26'], easter: [-2, 1] },
  CZ: { fixed: ['01-01', '05-01', '05-08', '07-05', '07-06', '09-28', '10-28', '11-17', '12-24', '12-25', '12-26'], easter: [-2, 1] },
  AT: { fixed: ['01-01', '01-06', '05-01', '08-15', '10-26', '11-01', '12-08', '12-25', '12-26'], easter: [1, 39, 50, 60] },
  PL: { fixed: ['01-01', '01-06', '05-01', '05-03', '08-15', '11-01', '11-11', '12-24', '12-25', '12-26'], easter: [0, 1, 49, 60] },
  DE: { fixed: ['01-01', '05-01', '10-03', '12-25', '12-26'], easter: [-2, 1, 39, 50] },
};

const ZONES: Record<string, string> = {
  'Europe/Bratislava': 'SK', 'Europe/Prague': 'CZ', 'Europe/Vienna': 'AT', 'Europe/Warsaw': 'PL',
  'Europe/Berlin': 'DE', 'Europe/Busingen': 'DE',
};

/** The holiday country for a company time zone, or null (weekends only). */
export function holidayCountry(timezone: string | null | undefined): string | null {
  return (timezone && ZONES[timezone]) || null;
}

/** Easter Sunday (Gregorian, anonymous algorithm) as UTC milliseconds. */
function easterSunday(year: number): number {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return Date.UTC(year, month - 1, day);
}

/** Is this YYYY-MM-DD a public holiday in the country? */
export function isHoliday(date: string, country: string | null): boolean {
  const rules = country ? COUNTRIES[country] : undefined;
  if (!rules || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  if (rules.fixed.includes(date.slice(5))) return true;
  const year = Number(date.slice(0, 4));
  const easter = easterSunday(year);
  return rules.easter.some((off) => new Date(easter + off * 86_400_000).toISOString().slice(0, 10) === date);
}

/** Saturday, Sunday or a public holiday. */
export function isWeekendOrHoliday(date: string, country: string | null): boolean {
  const t = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(t)) return false;
  const day = new Date(t).getUTCDay();
  return day === 0 || day === 6 || isHoliday(date, country);
}
