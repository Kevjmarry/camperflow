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

export type PriceUnit = "night" | "day";
export type I18n = Partial<Record<string, string>>;

export interface PricingSeason { id: string; start_date: string; end_date: string; min_nights: number | null }
export interface PricingRate { vehicle_id: string; season_id: string | null; price: number; min_nights: number | null }
export interface PricingCharge {
  id: string; kind: "fee" | "extra" | "package"; catalog_extra_id: string | null;
  name_i18n: I18n | null; description_i18n: I18n | null;
  calc: "per_booking" | "per_unit" | "percent"; amount: number; max_quantity: number;
  active?: boolean;
}
export interface PricingOverride { charge_id: string; vehicle_id: string; disabled: boolean; amount: number | null }
export interface PricingPackageItem { package_id: string; catalog_extra_id: string; quantity: number }

/** The company's price list, as returned by get_widget_pricing() (migration 096). */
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
}

export interface QuoteInput {
  vehicleId: string;
  pickupDate: string;   // YYYY-MM-DD
  returnDate: string;   // YYYY-MM-DD
  extras?: Record<string, number>; // catalog extra id → quantity
  packageId?: string | null;
  /** Returning-guest discount (migration 125): % off the rental price only, as a negative line. */
  discountPercent?: number | null;
}

export interface QuoteLine {
  kind: "rental" | "fee" | "package" | "extra" | "discount";
  chargeId?: string;
  catalogExtraId?: string;
  name?: I18n | null;
  quantity: number;     // units for rental; chargeable quantity for extras; 1 otherwise
  included?: number;    // extras: how many the package covers
  amount: number;
}

export type Quote =
  | { ok: true; unit: PriceUnit; currency: string; nights: number; units: number; rental: number; lines: QuoteLine[]; total: number }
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

export function quote(data: PricingData, input: QuoteInput): Quote {
  const start = parseDate(input.pickupDate);
  const end = parseDate(input.returnDate);
  if (start === null || end === null) return { ok: false, reason: "invalid_dates" };
  const nights = Math.round((end - start) / DAY_MS);
  if (nights < 1) return { ok: false, reason: "invalid_dates" };

  const vehicleRates = data.rates.filter((r) => r.vehicle_id === input.vehicleId);
  const baseRate = vehicleRates.find((r) => r.season_id === null);
  const rateFor = (season: PricingSeason | undefined) =>
    (season && vehicleRates.find((r) => r.season_id === season.id)) || baseRate;

  // Rental: one price per unit date.
  const units = data.unit === "day" ? nights + 1 : nights;
  let rental = 0;
  for (let i = 0; i < units; i++) {
    const rate = rateFor(seasonFor(isoDate(start + i * DAY_MS), data.seasons));
    if (!rate) return { ok: false, reason: "no_price" };
    rental += Number(rate.price);
  }
  rental = round2(rental);

  // Minimum stay: season of the pickup date.
  const pickupSeason = seasonFor(input.pickupDate, data.seasons);
  const seasonRate = pickupSeason ? vehicleRates.find((r) => r.season_id === pickupSeason.id) : undefined;
  const minNights = seasonRate?.min_nights ?? pickupSeason?.min_nights ?? baseRate?.min_nights ?? 1;
  if (nights < minNights) return { ok: false, reason: "min_stay", minNights };

  // Charges available for this vehicle, with overrides applied.
  const available = (c: PricingCharge) => {
    if (c.active === false) return null;
    const o = data.overrides.find((x) => x.charge_id === c.id && x.vehicle_id === input.vehicleId);
    if (o?.disabled) return null;
    return o?.amount != null ? Number(o.amount) : Number(c.amount);
  };
  const price = (c: PricingCharge, amount: number) =>
    c.calc === "per_unit" ? amount * units : c.calc === "percent" ? (rental * amount) / 100 : amount;

  const lines: QuoteLine[] = [{ kind: "rental", quantity: units, amount: rental }];

  for (const c of data.charges.filter((x) => x.kind === "fee")) {
    const amount = available(c);
    if (amount === null) continue;
    lines.push({ kind: "fee", chargeId: c.id, name: c.name_i18n, quantity: 1, amount: round2(price(c, amount)) });
  }

  const included: Record<string, number> = {};
  if (input.packageId) {
    const pkg = data.charges.find((x) => x.id === input.packageId && x.kind === "package");
    const amount = pkg ? available(pkg) : null;
    if (pkg && amount !== null) {
      lines.push({ kind: "package", chargeId: pkg.id, name: pkg.name_i18n, quantity: 1, amount: round2(price(pkg, amount)) });
      for (const item of data.package_items.filter((i) => i.package_id === pkg.id)) {
        included[item.catalog_extra_id] = (included[item.catalog_extra_id] ?? 0) + item.quantity;
      }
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
      amount: round2(price(c, amount) * chargeable),
    });
  }

  const pct = Number(input.discountPercent);
  if (pct > 0 && pct <= 50 && rental > 0) {
    lines.push({ kind: "discount", quantity: 1, amount: -round2((rental * pct) / 100) });
  }

  const total = round2(lines.reduce((sum, l) => sum + l.amount, 0));
  return { ok: true, unit: data.unit, currency: data.currency, nights, units, rental, lines, total };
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
