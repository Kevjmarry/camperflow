// Season calendar (migration 141, PR B): painting date ranges onto seasons. Pure functions on
// YYYY-MM-DD strings; a season's ranges are kept sorted, without overlaps, adjacent ones merged.

export type DateRange = { start_date: string; end_date: string };
/** Season id → its date ranges. */
export type SeasonDates = Record<string, DateRange[]>;

const DAY = 86_400_000;
const ms = (d: string) => Date.parse(d + 'T00:00:00Z');
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

export function addDays(d: string, n: number): string {
  return ymd(ms(d) + n * DAY);
}

/** Sorted, overlapping and touching ranges merged. */
export function normalize(ranges: DateRange[]): DateRange[] {
  const sorted = [...ranges].sort((a, b) => a.start_date.localeCompare(b.start_date));
  const out: DateRange[] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r.start_date <= addDays(last.end_date, 1)) {
      if (r.end_date > last.end_date) last.end_date = r.end_date;
    } else {
      out.push({ ...r });
    }
  }
  return out;
}

/** The ranges without the days from..to (inclusive). */
export function subtract(ranges: DateRange[], from: string, to: string): DateRange[] {
  const out: DateRange[] = [];
  for (const r of ranges) {
    if (r.end_date < from || r.start_date > to) { out.push({ ...r }); continue; }
    if (r.start_date < from) out.push({ start_date: r.start_date, end_date: addDays(from, -1) });
    if (r.end_date > to) out.push({ start_date: addDays(to, 1), end_date: r.end_date });
  }
  return out;
}

/** Give the days a..b (either order) to `seasonId`, taking them from any other season; null = clear them. */
export function paint(dates: SeasonDates, seasonId: string | null, a: string, b: string): SeasonDates {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const out: SeasonDates = {};
  for (const [id, ranges] of Object.entries(dates)) out[id] = subtract(ranges, from, to);
  if (seasonId) out[seasonId] = normalize([...(out[seasonId] ?? []), { start_date: from, end_date: to }]);
  return out;
}

/** Which season a day belongs to, or null. */
export function seasonOn(dates: SeasonDates, day: string): string | null {
  for (const [id, ranges] of Object.entries(dates)) {
    if (ranges.some((r) => r.start_date <= day && day <= r.end_date)) return id;
  }
  return null;
}

/** Seasons whose dates differ between the two. */
export function changedSeasons(before: SeasonDates, after: SeasonDates): string[] {
  const key = (r: DateRange[] | undefined) => JSON.stringify(normalize(r ?? []));
  const ids = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...ids].filter((id) => key(before[id]) !== key(after[id]));
}
