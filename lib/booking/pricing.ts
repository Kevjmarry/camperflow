import { holidayCountry, isWeekendOrHoliday } from "./holidays";
import type { CancellationTier } from "./cancellation";
// Shared price calculator for the booking system (PR 3).
// Used by the booking widget now, and later by booking requests (PR 4) and the staff inbox
// (PR 6), so guests and staff always see the same numbers. Pure functions, no I/O.
//
// Rules (decided 2026-12-03):
//   - Per night: units = nights (return date − pickup date). Per day: units = nights + 1
//     (pickup and return day both count).
//   - Each unit is priced by the season its date falls in: the vehicle's season price if set,
//     else the vehicle's base price. A unit with no price → no quote.
//   - Minimum stay comes from the season of the pickup date: vehicle season min → season min
//     → vehicle base min → 1. Compared against nights.
//   - Fees: per booking, × units, or % of the rental. Per-vehicle overrides can switch a
//     charge off or replace its amount.
//   - Package: its price, and the extras it includes are free up to the included quantity;
//     more of the same extra is charged at the normal price.
//   - Amounts are rounded to cents; all prices include VAT.
//
// Pricing rules (migration 192):
//   - A charge can apply (fee) or be bookable (extra, package) only for min_nights..max_nights.
//   - free_from_nights: an extra costs nothing from that many nights.
//   - calc 'per_week': amount × started weeks of the rental units.
//   - rule_trigger 'weekend_holiday': a fee per pickup and per return on a Saturday, Sunday or a
//     public holiday of the company's country (time zone); no such day → no line.
//   - Kilometres: each unit gets the km of its season's row for the van, else the van's default
//     row, else the company default; a row can be unlimited; no allowance at all = unlimited. An
//     extra with unlimited_km makes the stay unlimited. Same rule as booking_km_terms() in the DB.
//
// Extras system (migration 112):
//   - calc 'free' costs nothing (the item is still selected, e.g. for preparation).
//   - per_person charges are multiplied by the guests (adults + children; 1 when not given).
//   - min_amount / max_amount clamp a charge's line.
//   - Package parts: quantity × guests when per_person; parts the guest skipped (optional
//     ones, or ones with an included period they chose not to extend) are not included.
//     A part with included_units below the rental's units costs extension_amount per piece for
//     every unit after the included ones ("extension" line), e.g. VIP: Starlink free for 10
//     nights, then 5 per night.

export type PriceUnit = "night" | "day";
export type I18n = Partial<Record<string, string>>;

export interface PricingSeason { id: string; start_date: string; end_date: string; min_nights: number | null }
export interface PricingRate {
  vehicle_id: string; season_id: string | null; price: number; min_nights: number | null;
  /** Migration 192: km included per unit (empty = the van's default row, then the company default) / unlimited. */
  km_per_day?: number | null; km_unlimited?: boolean | null;
}
export interface PricingCharge {
  id: string; kind: "fee" | "extra" | "package"; catalog_extra_id: string | null;
  name_i18n: I18n | null; description_i18n: I18n | null;
  calc: "per_booking" | "per_unit" | "percent" | "free" | "per_week"; amount: number; max_quantity: number;
  active?: boolean;
  per_person?: boolean; vat_rate?: number | null; min_amount?: number | null; max_amount?: number | null;
  /** Migration 192: stays this charge applies to / can be booked for; free extras from N nights. */
  min_nights?: number | null; max_nights?: number | null; free_from_nights?: number | null;
  rule_trigger?: "weekend_holiday" | null; unlimited_km?: boolean | null;
  /** Migration 202: bookable / applied only when the pickup day is in one of these seasons (empty = always). */
  season_ids?: string[] | null;
}
export interface PricingOverride { charge_id: string; vehicle_id: string; disabled: boolean; amount: number | null }
export interface PricingPackageItem {
  package_id: string; catalog_extra_id: string; quantity: number;
  included_units?: number | null; extension_amount?: number | null; per_person?: boolean; optional?: boolean;
}

/** A company discount (migration 172): % (max 50) or fixed amount off the rental price, when all set conditions fit. */
export interface PricingDiscount {
  id: string; name: string; value_type: "percent" | "amount"; value: number;
  min_nights?: number | null; min_days_ahead?: number | null; max_days_ahead?: number | null;
  pickup_from?: string | null; pickup_to?: string | null; vehicle_ids?: string[] | null;
  valid_from?: string | null; valid_to?: string | null;
  /** Migration 204 (codes): only for trips whose pickup day is in one of these seasons (empty = all trips). */
  season_ids?: string[] | null;
  /** Names of those seasons (check_discount_code only), for the widget's "only for pickups in" note. */
  season_names?: string[] | null;
}

/** The company's price list, as returned by get_widget_pricing() (migration 096). */
export interface StayOfferPricing { vehicleId: string; pickupDate: string; returnDate: string; unitPrice: number | null }

export interface PricingData {
  unit: PriceUnit;
  currency: string;
  seasons: PricingSeason[];
  rates: PricingRate[];
  charges: PricingCharge[];
  overrides: PricingOverride[];
  package_items: PricingPackageItem[];
  /** Widget only: a valid returning-guest offer from the page URL (get_rebook_offer, migration 125). */
  rebook?: { code: string; percent: number } | null;
  /** Short-stay link (migration 213), checked in the database: one van and dates, no minimum stay,
   *  and its own price per night/day (null = the normal prices). */
  stayOffer?: StayOfferPricing | null;
  /** Widget only: the company's active discounts and its date (get_widget_discounts, migration 172). */
  discounts?: PricingDiscount[];
  today?: string | null;
  /** Widget only: the company has active discount codes, so the widget shows a code field (migration 173). */
  hasCodes?: boolean;
  /** Widget only (migration 176): 'pickup' = minimum stay of the pickup day's season (default);
   *  'longest' = the longest minimum of all seasons the stay touches. */
  minStayRule?: "pickup" | "longest";
  /** Migration 192: the company's km default and time zone (public holidays). */
  rules?: { km_per_day?: number | null; extra_km_price?: number | null; timezone?: string | null; cancellation?: CancellationTier[] | null } | null;
  /** Widget only (migration 193): 'best' = the biggest discount wins (default); 'add' = every fitting
   *  discount adds up (returning-guest one included), capped at max_percent of the rental price. */
  stack?: { mode?: "best" | "add" | null; max_percent?: number | null } | null;
  /** Locations (migration 194): the one-way fee for the chosen pickup → return site pair. */
  oneWayFee?: number | null;
}

export interface QuoteInput {
  vehicleId: string;
  pickupDate: string;   // YYYY-MM-DD
  returnDate: string;   // YYYY-MM-DD
  extras?: Record<string, number>; // catalog extra id → quantity
  packageId?: string | null;
  adults?: number | null;
  children?: number | null;
  /** Package parts (catalog ids) the guest left out or did not extend. */
  packageSkip?: string[];
  /** Returning-guest discount (migration 125), or a request's saved discount: % off the rental price only. */
  discountPercent?: number | null;
  /** A request's saved fixed-amount discount (migration 172), capped at the rental price. */
  discountAmount?: number | null;
  /** Widget: also try the company's discounts (data.discounts) on data.today; the biggest one wins. */
  autoDiscounts?: boolean;
}

export interface QuoteLine {
  kind: "rental" | "fee" | "package" | "extra" | "extension" | "discount" | "one_way";
  chargeId?: string;
  catalogExtraId?: string;
  name?: I18n | null;
  quantity: number;     // units for rental; chargeable quantity for extras; pieces for extensions; 1 otherwise
  included?: number;    // extras: how many the package covers
  persons?: number;     // per-person extras: the guests each piece is charged for (shown as pieces × persons)
  extraUnits?: number;  // extensions: nights/days after the included ones
  amount: number;
  /** discount lines: the company discount that won (none for the returning-guest discount). */
  discountId?: string;
  discountName?: string;
  /** 'add' mode (migration 193): every company discount in the total. */
  discountIds?: string[];
  /** 206: a season-limited code covered only part of the stay: nights (or days) inside its seasons, of all. */
  seasonUnits?: { inside: number; total: number };
}

/** Kilometres of a stay (migration 192): included km, or unlimited; price per km over. */
export interface KmTerms { unlimited: boolean; allowance: number | null; extraKmPrice: number | null; byExtra: boolean }

export type Quote =
  | { ok: true; unit: PriceUnit; currency: string; nights: number; units: number; rental: number; lines: QuoteLine[]; total: number; km?: KmTerms | null }
  | { ok: false; reason: "invalid_dates" | "no_price" | "min_stay"; minNights?: number };

const DAY_MS = 86_400_000;

export function round2(x: number): number {
  return Math.round((x + Number.EPSILON) * 100) / 100;
}

function parseDate(s: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const t = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(t) ? null : t;
}

const isoDate = (t: number) => new Date(t).toISOString().slice(0, 10);

function seasonFor(date: string, seasons: PricingSeason[]): PricingSeason | undefined {
  return seasons.find((s) => s.start_date <= date && date <= s.end_date);
}

/** Widget (176): does this van have a price on this date? Dates without one show as unavailable. */
export function hasPrice(data: PricingData, vehicleId: string, date: string): boolean {
  const rates = data.rates.filter((r) => r.vehicle_id === vehicleId);
  if (rates.some((r) => r.season_id === null)) return true;
  const season = seasonFor(date, data.seasons);
  return !!season && rates.some((r) => r.season_id === season.id);
}

export function quote(data: PricingData, input: QuoteInput): Quote {
  const start = parseDate(input.pickupDate);
  const end = parseDate(input.returnDate);
  if (start === null || end === null) return { ok: false, reason: "invalid_dates" };
  const nights = Math.round((end - start) / DAY_MS);
  if (nights < 1) return { ok: false, reason: "invalid_dates" };

  // Short-stay link (migration 213): for exactly its van and dates, no minimum stay, and its own
  // price per night (or day) when set, instead of the season prices.
  const so = data.stayOffer;
  const offer = so && so.vehicleId === input.vehicleId && so.pickupDate === input.pickupDate && so.returnDate === input.returnDate ? so : null;
  const vehicleRates = data.rates.filter((r) => r.vehicle_id === input.vehicleId);
  const baseRate = vehicleRates.find((r) => r.season_id === null);
  const rateFor = (season: PricingSeason | undefined) =>
    (season && vehicleRates.find((r) => r.season_id === season.id)) || baseRate;

  // Rental: one price per unit date.
  const units = data.unit === "day" ? nights + 1 : nights;
  let rental = 0;
  const unitPrices: { date: string; price: number }[] = [];
  for (let i = 0; i < units; i++) {
    const date = isoDate(start + i * DAY_MS);
    const rate = rateFor(seasonFor(date, data.seasons));
    const offered = offer?.unitPrice;
    if (offered != null && offered >= 0) { rental += offered; unitPrices.push({ date, price: offered }); continue; }
    if (!rate) return { ok: false, reason: "no_price" };
    rental += Number(rate.price);
    unitPrices.push({ date, price: Number(rate.price) });
  }
  rental = round2(rental);

  // Minimum stay (Epic setup item 25, Kevin 2026-12-13): set per van per season only, by the season
  // of the pickup date; an empty season row follows the van's default row. Seasons themselves
  // carry no minimum any more (rate_seasons.min_nights is ignored).
  // 176: a company can choose "the longest minimum of all seasons the stay touches" instead.
  const minFor = (date: string) => {
    const season = seasonFor(date, data.seasons);
    const seasonRate = season ? vehicleRates.find((r) => r.season_id === season.id) : undefined;
    return seasonRate?.min_nights ?? baseRate?.min_nights ?? 1;
  };
  let minNights = minFor(input.pickupDate);
  if (data.minStayRule === "longest") {
    for (let i = 1; i < units; i++) minNights = Math.max(minNights, minFor(isoDate(start + i * DAY_MS)));
  }
  if (nights < minNights && !offer) return { ok: false, reason: "min_stay", minNights };

  // Charges available for this vehicle, with overrides applied.
  const available = (c: PricingCharge) => {
    if (c.active === false) return null;
    if (!chargeFitsStay(c, nights, { seasons: data.seasons, pickupDate: input.pickupDate })) return null;
    const o = data.overrides.find((x) => x.charge_id === c.id && x.vehicle_id === input.vehicleId);
    if (o?.disabled) return null;
    return o?.amount != null ? Number(o.amount) : Number(c.amount);
  };
  const adults = input.adults != null && input.adults > 0 ? Math.floor(input.adults) : 0;
  const children = input.children != null && input.children > 0 ? Math.floor(input.children) : 0;
  const guests = Math.max(1, adults + children);
  const clamp = (c: PricingCharge, x: number) => {
    let v = x;
    if (c.min_amount != null) v = Math.max(v, Number(c.min_amount));
    if (c.max_amount != null) v = Math.min(v, Number(c.max_amount));
    return v;
  };
  // One piece of a charge (extras multiply by quantity afterwards).
  const price = (c: PricingCharge, amount: number) => {
    if (c.calc === "free") return 0;
    if (c.free_from_nights != null && nights >= c.free_from_nights) return 0;
    const base = c.calc === "per_unit" ? amount * units : c.calc === "per_week" ? amount * Math.ceil(units / 7)
      : c.calc === "percent" ? (rental * amount) / 100 : amount;
    return c.per_person ? base * guests : base;
  };

  const lines: QuoteLine[] = [{ kind: "rental", quantity: units, amount: rental }];

  for (const c of data.charges.filter((x) => x.kind === "fee")) {
    const amount = available(c);
    if (amount === null) continue;
    if (c.rule_trigger === "weekend_holiday") {
      const country = holidayCountry(data.rules?.timezone);
      const cases = [input.pickupDate, input.returnDate].filter((d) => isWeekendOrHoliday(d, country)).length;
      if (cases === 0) continue;
      lines.push({ kind: "fee", chargeId: c.id, name: c.name_i18n, quantity: cases, amount: round2(clamp(c, price(c, amount) * cases)) });
      continue;
    }
    lines.push({ kind: "fee", chargeId: c.id, name: c.name_i18n, quantity: 1, amount: round2(clamp(c, price(c, amount))) });
  }

  const included: Record<string, number> = {};
  const extensions: QuoteLine[] = [];
  if (input.packageId) {
    const pkg = data.charges.find((x) => x.id === input.packageId && x.kind === "package");
    const amount = pkg ? available(pkg) : null;
    if (pkg && amount !== null) {
      lines.push({ kind: "package", chargeId: pkg.id, name: pkg.name_i18n, quantity: 1, amount: round2(clamp(pkg, price(pkg, amount))) });
      const skip = new Set(input.packageSkip ?? []);
      for (const item of data.package_items.filter((i) => i.package_id === pkg.id)) {
        if (skip.has(item.catalog_extra_id) && isSkippable(item, units)) continue;
        const pieces = item.quantity * (item.per_person ? guests : 1);
        included[item.catalog_extra_id] = (included[item.catalog_extra_id] ?? 0) + pieces;
        const extraUnits = item.included_units != null ? Math.max(0, units - item.included_units) : 0;
        if (extraUnits > 0 && item.extension_amount != null) {
          extensions.push({
            kind: "extension", chargeId: pkg.id, catalogExtraId: item.catalog_extra_id, quantity: pieces, extraUnits,
            amount: round2(Number(item.extension_amount) * extraUnits * pieces),
          });
        }
      }
      lines.push(...extensions);
    }
  }

  for (const [catalogId, wanted] of Object.entries(input.extras ?? {})) {
    const c = data.charges.find((x) => x.kind === "extra" && x.catalog_extra_id === catalogId);
    const amount = c ? available(c) : null;
    if (!c || amount === null || !(wanted > 0)) continue;
    const qty = Math.min(Math.floor(wanted), c.max_quantity);
    const free = Math.min(qty, included[catalogId] ?? 0);
    const chargeable = qty - free;
    lines.push({
      kind: "extra", chargeId: c.id, catalogExtraId: catalogId, quantity: chargeable, included: free,
      ...(c.per_person ? { persons: guests } : {}),
      amount: chargeable > 0 ? round2(clamp(c, price(c, amount) * chargeable)) : 0,
    });
  }

  // Discounts lower the rental price only; when several fit, only the biggest applies (Kevin 2026-12-13).
  const best = bestDiscount(data, input, rental, nights, unitPrices);
  if (best && best.amount > 0) {
    lines.push({ kind: "discount", quantity: 1, amount: -best.amount, ...(best.id ? { discountId: best.id, discountName: best.name } : {}), ...(best.ids ? { discountIds: best.ids } : {}),
      ...(best.seasonUnits ? { seasonUnits: best.seasonUnits } : {}) });
  }

  // Locations (194): returned at another site. Not part of the rental price, so never discounted.
  if (data.oneWayFee != null && data.oneWayFee > 0) lines.push({ kind: "one_way", quantity: 1, amount: round2(data.oneWayFee) });

  const total = round2(lines.reduce((sum, l) => sum + l.amount, 0));
  const unlimitedByExtra = lines.some((l) => (l.kind === "extra" && (l.quantity + (l.included ?? 0)) > 0 || l.kind === "package")
    && hasUnlimitedKm(data, l, included));
  const km = kmTerms(data, input.vehicleId, input.pickupDate, units, unlimitedByExtra);
  return { ok: true, unit: data.unit, currency: data.currency, nights, units, rental, lines, total, km };
}

/** Migration 192: may this charge be used for a stay of `nights`? */
export function chargeFitsStay(c: Pick<PricingCharge, "min_nights" | "max_nights" | "season_ids">, nights: number,
  when?: { seasons: PricingSeason[]; pickupDate: string }): boolean {
  if (c.min_nights != null && nights < c.min_nights) return false;
  if (c.max_nights != null && nights > c.max_nights) return false;
  // Migration 202: only in the chosen seasons, by the pickup day's season (as the minimum stay).
  if (when && c.season_ids?.length) {
    const season = seasonFor(when.pickupDate.slice(0, 10), when.seasons);
    if (!season || !c.season_ids.includes(season.id)) return false;
  }
  return true;
}

/** Migration 202: could this charge be booked (or would it apply) for this van and stay? Active,
 *  not switched off for the van, stay length and the pickup day's season. */
export function chargeBookable(data: PricingData, c: PricingCharge, vehicleId: string, pickupDate: string, returnDate: string): boolean {
  if (c.active === false) return false;
  if (data.overrides.some((o) => o.charge_id === c.id && o.vehicle_id === vehicleId && o.disabled)) return false;
  const start = parseDate(pickupDate);
  const end = parseDate(returnDate);
  if (start === null || end === null) return false;
  return chargeFitsStay(c, Math.round((end - start) / DAY_MS), { seasons: data.seasons, pickupDate });
}

/** Is an unlimited-km extra booked by this line (an extra, or a package that includes one)? */
function hasUnlimitedKm(data: PricingData, l: QuoteLine, included: Record<string, number>): boolean {
  const isUnlimited = (catalogId: string) => data.charges.some((c) => c.kind === "extra" && c.catalog_extra_id === catalogId && c.unlimited_km);
  if (l.kind === "extra") return !!l.catalogExtraId && isUnlimited(l.catalogExtraId);
  return Object.entries(included).some(([id, n]) => n > 0 && isUnlimited(id));
}

/**
 * Kilometres of a stay (migration 192; same rule as booking_km_terms() in the DB): per unit, the
 * van's row for that date's season, else the van's default row, else the company default; any
 * unlimited unit (or none set at all) makes the stay unlimited. null when no km is set anywhere
 * for this van and no extra-km price exists (nothing to show).
 */
export function kmTerms(data: PricingData, vehicleId: string, pickupDate: string, units: number, unlimitedByExtra = false): KmTerms | null {
  const start = parseDate(pickupDate);
  if (start === null) return null;
  const rates = data.rates.filter((r) => r.vehicle_id === vehicleId);
  const base = rates.find((r) => r.season_id === null);
  const companyKm = data.rules?.km_per_day ?? null;
  const extraKmPrice = data.rules?.extra_km_price ?? null;
  const anySet = companyKm != null || rates.some((r) => r.km_per_day != null || r.km_unlimited);
  if (!anySet && extraKmPrice == null) return null;
  if (unlimitedByExtra) return { unlimited: true, allowance: null, extraKmPrice, byExtra: true };
  let total = 0;
  for (let i = 0; i < units; i++) {
    const season = seasonFor(isoDate(start + i * DAY_MS), data.seasons);
    const row = season ? rates.find((r) => r.season_id === season.id) : undefined;
    if (row?.km_unlimited) return { unlimited: true, allowance: null, extraKmPrice, byExtra: false };
    if (row?.km_per_day != null) { total += row.km_per_day; continue; }
    if (base?.km_unlimited) return { unlimited: true, allowance: null, extraKmPrice, byExtra: false };
    if (base?.km_per_day != null) { total += base.km_per_day; continue; }
    if (companyKm != null) { total += companyKm; continue; }
    return { unlimited: true, allowance: null, extraKmPrice, byExtra: false };
  }
  return { unlimited: false, allowance: total, extraKmPrice, byExtra: false };
}

const daysBetween = (from: string, to: string): number | null => {
  const a = parseDate(from); const b = parseDate(to);
  return a === null || b === null ? null : Math.round((b - a) / DAY_MS);
};

/** The unit dates of a stay: each night (pickup … the night before return), or each day (pickup … return). */
export function stayDates(pickupDate: string, returnDate: string | undefined, unit: PriceUnit | undefined): string[] {
  const a = parseDate(pickupDate);
  const b = returnDate ? parseDate(returnDate) : null;
  if (a === null) return [];
  if (b === null || b <= a) return [isoDate(a)];
  const n = Math.round((b - a) / DAY_MS) + (unit === "day" ? 1 : 0);
  return Array.from({ length: n }, (_, i) => isoDate(a + i * DAY_MS));
}

/** 206: is this date in one of the discount's seasons (any of their date ranges)? */
function inDiscountSeasons(seasonIds: string[], seasons: PricingSeason[] | undefined, date: string): boolean {
  return (seasons ?? []).some((s) => seasonIds.includes(s.id) && s.start_date <= date && date <= s.end_date);
}

/** 206: how many nights (or days) of a stay fall in a season-limited discount's seasons. */
export function seasonUnits(seasonIds: string[] | null | undefined, seasons: PricingSeason[] | undefined,
  pickupDate: string, returnDate: string, unit: PriceUnit | undefined): { inside: number; total: number } {
  const dates = stayDates(pickupDate, returnDate, unit);
  if (!seasonIds || seasonIds.length === 0) return { inside: dates.length, total: dates.length };
  return { inside: dates.filter((d) => inDiscountSeasons(seasonIds, seasons, d)).length, total: dates.length };
}

/** Why a company discount doesn't fit this booking, booked on `today` (null = it fits).
 *  valid_from/valid_to are the days a request can be sent; pickup dates check the pickup day;
 *  seasons (206): at least one night (or day) of the stay is in one of them. */
export type DiscountMiss = "request_dates" | "min_nights" | "days_ahead" | "pickup_dates" | "season" | "vehicle";
export function discountMiss(d: PricingDiscount, input: { vehicleId: string; pickupDate: string; returnDate?: string }, nights: number, today: string,
  seasons?: PricingSeason[], unit?: PriceUnit): DiscountMiss | null {
  if (d.valid_from && today < d.valid_from) return "request_dates";
  if (d.valid_to && today > d.valid_to) return "request_dates";
  if (d.min_nights != null && nights < d.min_nights) return "min_nights";
  const ahead = daysBetween(today, input.pickupDate);
  if (ahead === null) return "days_ahead";
  if (d.min_days_ahead != null && ahead < d.min_days_ahead) return "days_ahead";
  if (d.max_days_ahead != null && ahead > d.max_days_ahead) return "days_ahead";
  if (d.pickup_from && input.pickupDate < d.pickup_from) return "pickup_dates";
  if (d.pickup_to && input.pickupDate > d.pickup_to) return "pickup_dates";
  // 206: one night (or day) of the stay in the discount's seasons is enough (as discount_season_ok on
  // the server); only those nights are discounted (bestDiscount). Without a return date: the pickup day.
  if (d.season_ids && d.season_ids.length) {
    const dates = stayDates(input.pickupDate.slice(0, 10), input.returnDate?.slice(0, 10), unit);
    if (!dates.some((date) => inDiscountSeasons(d.season_ids!, seasons, date))) return "season";
  }
  if (d.vehicle_ids && d.vehicle_ids.length && !d.vehicle_ids.includes(input.vehicleId)) return "vehicle";
  return null;
}

/** Does a company discount fit this booking, booked on `today`? */
export function discountFits(d: PricingDiscount, input: { vehicleId: string; pickupDate: string; returnDate?: string }, nights: number, today: string,
  seasons?: PricingSeason[], unit?: PriceUnit): boolean {
  return discountMiss(d, input, nights, today, seasons, unit) === null;
}

/** Money a discount takes off a rental price: % or fixed amount, never more than the rental. */
export function discountValue(valueType: "percent" | "amount", value: number, rental: number): number {
  const v = Number(value);
  if (!(v > 0) || !(rental > 0)) return 0;
  if (valueType === "percent") return v <= 50 ? round2((rental * v) / 100) : 0;
  return round2(Math.min(v, rental));
}

type DiscountOption = { amount: number; id?: string; name?: string; seasonUnits?: { inside: number; total: number } };
function bestDiscount(data: PricingData, input: QuoteInput, rental: number, nights: number,
  unitPrices: { date: string; price: number }[]): (DiscountOption & { ids?: string[] }) | null {
  const options: DiscountOption[] = [];
  const pct = Number(input.discountPercent);
  if (pct > 0) options.push({ amount: discountValue("percent", pct, rental) });
  const fixed = Number(input.discountAmount);
  if (fixed > 0) options.push({ amount: discountValue("amount", fixed, rental) });
  if (input.autoDiscounts && data.today) {
    for (const d of data.discounts ?? []) {
      if (!discountFits(d, input, nights, data.today, data.seasons, data.unit)) continue;
      if (d.season_ids && d.season_ids.length) {
        // 206: only the nights inside the code's seasons are discounted; a fixed amount is shared by nights.
        const inside = unitPrices.filter((u) => inDiscountSeasons(d.season_ids!, data.seasons, u.date));
        const inRental = round2(inside.reduce((a, u) => a + u.price, 0));
        const amount = d.value_type === "percent"
          ? discountValue("percent", d.value, inRental)
          : round2(Math.min(discountValue("amount", d.value, rental) * (inside.length / Math.max(1, unitPrices.length)), inRental));
        const partial = inside.length < unitPrices.length ? { seasonUnits: { inside: inside.length, total: unitPrices.length } } : {};
        options.push({ amount, id: d.id, name: d.name, ...partial });
        continue;
      }
      options.push({ amount: discountValue(d.value_type, d.value, rental), id: d.id, name: d.name });
    }
  }
  // 193: 'add' mode — everything that fits adds up, capped at max_percent of the rental and the rental.
  if (data.stack?.mode === "add" && options.length > 0) {
    const cap = data.stack.max_percent != null && data.stack.max_percent > 0 ? round2((rental * Number(data.stack.max_percent)) / 100) : rental;
    const sum = round2(Math.min(options.reduce((a, o) => a + o.amount, 0), cap, rental));
    const company = options.filter((o) => o.id);
    return {
      amount: sum,
      ...(company.length ? { id: company[0].id, name: company.map((o) => o.name).join(" + "), ids: company.map((o) => o.id as string) } : {}),
    };
  }
  // Biggest wins; on a tie the returning-guest / saved discount (listed first) stays.
  return options.reduce<DiscountOption | null>((b, o) => (!b || o.amount > b.amount ? o : b), null);
}

/** A package part the guest may leave out: an optional one, or one whose included period is
 *  shorter than the rental (not extending it means it is not supplied). */
export function isSkippable(item: Pick<PricingPackageItem, "optional" | "included_units">, units: number): boolean {
  return item.optional === true || (item.included_units != null && item.included_units < units);
}

/** Name in the guest's language, falling back to English, then any filled-in language. */
export function localName(name: I18n | null | undefined, lang: string): string {
  if (!name) return "";
  return name[lang]?.trim() || name.en?.trim() || Object.values(name).find((v) => v?.trim())?.trim() || "";
}

export function formatMoney(amount: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, { style: "currency", currency }).format(amount);
  } catch {
    return `${amount.toFixed(2)} ${currency}`;
  }
}
