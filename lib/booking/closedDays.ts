// Closed dates per vehicle (Kevin 2026-12-08): days a vehicle can't be rented (e.g. winter). They
// are saved as the vehicle's blocked periods (vehicle_blocks, manual, label "Closed"), so the
// widget, booking requests and the timeline already respect them. Pure planning on YYYY-MM-DD day
// ranges; the calendar turns a plan into API calls.

import { addDays, normalize, subtract, type DateRange } from './seasonPaint';

export const CLOSED_LABEL = 'Closed';

export type ClosedBlock = { id: string; range: DateRange };
export type ClosedPlan = { remove: string[]; add: DateRange[] };

const same = (a: DateRange[], b: DateRange[]) =>
  a.length === b.length && a.every((r, i) => r.start_date === b[i].start_date && r.end_date === b[i].end_date);

/**
 * Closing (close = true) or opening days from..to (inclusive, either order) for one vehicle,
 * given its existing "Closed" blocks. Touching blocks are merged into one; opening the middle
 * of a block splits it. Blocks that don't change are left alone.
 */
export function planClosed(blocks: ClosedBlock[], a: string, b: string, close: boolean): ClosedPlan {
  const [from, to] = a <= b ? [a, b] : [b, a];
  const lo = close ? addDays(from, -1) : from;
  const hi = close ? addDays(to, 1) : to;
  const affected = blocks.filter((k) => k.range.start_date <= hi && k.range.end_date >= lo);
  const current = normalize(affected.map((k) => k.range));
  const next = close ? normalize([...current, { start_date: from, end_date: to }]) : subtract(current, from, to);
  if (same(current, next) && affected.length === current.length) return { remove: [], add: [] };
  return { remove: affected.map((k) => k.id), add: next };
}

/** Days (YYYY-MM-DD) covered by any of the ranges. */
export function daysIn(ranges: DateRange[]): Set<string> {
  const out = new Set<string>();
  for (const r of ranges) for (let d = r.start_date; d <= r.end_date; d = addDays(d, 1)) out.add(d);
  return out;
}

/** Local calendar day of a timestamp (the staff member's browser time zone). */
export function localDay(t: string | number | Date): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** A block's start/end timestamps as the whole days it covers (end is exclusive). */
export function blockDays(startAt: string, endAt: string): DateRange {
  return { start_date: localDay(startAt), end_date: localDay(new Date(endAt).getTime() - 1) };
}

/** Day range → start/end timestamps for vehicle_blocks: local midnight to the next midnight. */
export function rangeTimes(r: DateRange): { startAt: string; endAt: string } {
  return {
    startAt: new Date(`${r.start_date}T00:00:00`).toISOString(),
    endAt: new Date(`${addDays(r.end_date, 1)}T00:00:00`).toISOString(),
  };
}

/** Time spans [start, end) (ms) covered in every one of the lists: the company's shared closed
 *  periods, when each list is one van's "Closed" blocks. Empty when a list is empty. */
export function sharedSpans(lists: [number, number][][]): [number, number][] {
  if (lists.length === 0) return [];
  const norm = (l: [number, number][]) => {
    const s = [...l].sort((a, b) => a[0] - b[0]);
    const out: [number, number][] = [];
    for (const [a, b] of s) {
      const last = out[out.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b); else out.push([a, b]);
    }
    return out;
  };
  let acc = norm(lists[0]);
  for (const l of lists.slice(1)) {
    const n = norm(l); const next: [number, number][] = [];
    let i = 0, j = 0;
    while (i < acc.length && j < n.length) {
      const a = Math.max(acc[i][0], n[j][0]), b = Math.min(acc[i][1], n[j][1]);
      if (a < b) next.push([a, b]);
      if (acc[i][1] < n[j][1]) i++; else j++;
    }
    acc = next;
  }
  return acc;
}
