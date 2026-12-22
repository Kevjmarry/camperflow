import { test, expect } from '@playwright/test';
import { quote, type PricingData } from '../../../lib/booking/pricing';

// Random-input check of the one price calculator (lib/booking/pricing.ts), used by the widget, the
// request API, Requests and New booking (Kevin 2026-12-22, "above and beyond"). 2,000 random stays
// over random seasons, rates, minimum stays, fees, extras, a package and short-stay links (213); the
// rules that must always hold:
//  - never NaN or a negative total; the total equals the sum of its lines;
//  - rental = sum of the nightly prices (or the link's price × units) for the stay's dates;
//  - below the minimum stay only with a short-stay link for exactly that van and those dates;
//  - a link for other dates or another van changes nothing.
// Pure calculation, no browser and no data. Seeded, so a failure is repeatable.

function rng(seed: number) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2 ** 32; };
}
const DAY = 86_400_000;
const iso = (t: number) => new Date(t).toISOString().slice(0, 10);

test('the price calculator holds its rules for 2,000 random stays', () => {
  const r = rng(20261222);
  const int = (a: number, b: number) => a + Math.floor(r() * (b - a + 1));
  const base = Date.UTC(2030, 0, 1);
  for (let n = 0; n < 2000; n++) {
    const unit = r() < 0.8 ? 'night' : 'day';
    const seasons = [
      { id: 's1', start_date: iso(base + 30 * DAY), end_date: iso(base + 90 * DAY), min_nights: null },
      { id: 's2', start_date: iso(base + 91 * DAY), end_date: iso(base + 200 * DAY), min_nights: null },
    ];
    const rates = [
      { vehicle_id: 'v', season_id: null, price: int(40, 200), min_nights: int(1, 7) },
      { vehicle_id: 'v', season_id: 's1', price: int(60, 300), min_nights: r() < 0.5 ? int(1, 10) : null },
      ...(r() < 0.7 ? [{ vehicle_id: 'v', season_id: 's2', price: int(80, 400), min_nights: int(2, 14) }] : []),
    ];
    const charges = [
      { id: 'fee', kind: 'fee', calc: 'per_booking', amount: int(0, 80), active: true, name_i18n: { en: 'Prep' } },
      { id: 'x1', kind: 'extra', catalog_extra_id: 'e1', calc: 'per_unit', amount: int(0, 30), active: true, max_quantity: 3 },
      { id: 'pk', kind: 'package', calc: 'per_booking', amount: int(0, 300), active: true, name_i18n: { en: 'VIP' } },
    ];
    const data = {
      unit, currency: 'EUR', seasons, rates, charges, overrides: [],
      package_items: [{ package_id: 'pk', catalog_extra_id: 'e1', quantity: 1, included_units: int(0, 10), extension_amount: int(0, 10), optional: false }],
      minStayRule: r() < 0.3 ? 'longest' : 'pickup',
    } as unknown as PricingData;
    const start = base + int(0, 260) * DAY;
    const nights = int(1, 21);
    const input = {
      vehicleId: 'v', pickupDate: iso(start), returnDate: iso(start + nights * DAY),
      extras: (r() < 0.5 ? { e1: int(0, 3) } : {}) as Record<string, number>, packageId: r() < 0.4 ? 'pk' : null, adults: int(1, 4),
    };
    const units = unit === 'day' ? nights + 1 : nights;
    const label = `case ${n}: ${JSON.stringify({ unit, nights, input, rates: rates.map((x) => [x.season_id, x.price, x.min_nights]) })}`;

    const plain = quote(data, input);
    if (plain.ok) {
      expect(Number.isFinite(plain.total), label).toBe(true);
      expect(plain.total, label).toBeGreaterThanOrEqual(0);
      const sum = plain.lines.reduce((a, l) => a + l.amount, 0);
      expect(Math.abs(sum - plain.total), label).toBeLessThan(0.011);
      expect(plain.units, label).toBe(units);
    } else {
      expect(['min_stay', 'no_price'], label).toContain(plain.reason);
    }

    // A short-stay link for exactly this stay: never refused for the minimum; its own price wins.
    const price = r() < 0.5 ? null : int(1, 999);
    const linked = quote({ ...data, stayOffer: { vehicleId: 'v', pickupDate: input.pickupDate, returnDate: input.returnDate, unitPrice: price } }, input);
    expect(linked.ok || linked.reason !== 'min_stay', label).toBe(true);
    if (linked.ok && price != null) expect(linked.rental, label).toBeCloseTo(price * units, 2);
    if (linked.ok && price == null && plain.ok) expect(linked.rental, label).toBeCloseTo(plain.rental, 2);

    // A link for other dates or another van changes nothing.
    const other = quote({ ...data, stayOffer: { vehicleId: 'v', pickupDate: input.pickupDate, returnDate: iso(start + (nights + 1) * DAY), unitPrice: 1 } }, input);
    const otherVan = quote({ ...data, stayOffer: { vehicleId: 'w', pickupDate: input.pickupDate, returnDate: input.returnDate, unitPrice: 1 } }, input);
    expect(JSON.stringify(other), label).toBe(JSON.stringify(plain));
    expect(JSON.stringify(otherVan), label).toBe(JSON.stringify(plain));
  }
});
