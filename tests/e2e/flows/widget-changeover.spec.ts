import { test, expect } from '@playwright/test';
import { sameDayChangeover, stayIsFree } from '../../../lib/widget/availability';

// Same-day changeover in the widget (Kevin 2026-12-28): one guest can return and the next pick up
// on the same day only when the company's return time is earlier than its pickup time.
// Otherwise a booking's first and last day are both taken.

test('changeover: only when the return time is before the pickup time', () => {
  expect(sameDayChangeover('15:00', '10:00')).toBe(true);
  expect(sameDayChangeover('15:00:00', '10:00:00')).toBe(true); // time columns come with seconds
  expect(sameDayChangeover('15:00', '19:00')).toBe(false); // return 19:00 (Epic): no time to turn the van around
  expect(sameDayChangeover('12:00', '12:00')).toBe(false); // equal times (Alpine): no changeover
  expect(sameDayChangeover(null, null)).toBe(true); // not set: the defaults bookings use (15:00 / 10:00)
});

test('stays next to a booking follow the rule on both sides', () => {
  const booking = [{ start: '2031-06-10', end: '2031-06-15', booking: true }];
  // With changeover: return on the booking's first day, pick up on its last day.
  expect(stayIsFree(booking, '2031-06-05', '2031-06-10', true)).toBe(true);
  expect(stayIsFree(booking, '2031-06-15', '2031-06-20', true)).toBe(true);
  // Without: both days are taken; a day in between is free.
  expect(stayIsFree(booking, '2031-06-05', '2031-06-10', false)).toBe(false);
  expect(stayIsFree(booking, '2031-06-15', '2031-06-20', false)).toBe(false);
  expect(stayIsFree(booking, '2031-06-05', '2031-06-09', false)).toBe(true);
  expect(stayIsFree(booking, '2031-06-16', '2031-06-20', false)).toBe(true);
  // Overlaps are refused either way.
  expect(stayIsFree(booking, '2031-06-08', '2031-06-12', true)).toBe(false);
});

test('blocks (closed dates, unpriced days) keep the day after them free in both modes', () => {
  const block = [{ start: '2031-06-10', end: '2031-06-15' }];
  expect(stayIsFree(block, '2031-06-15', '2031-06-20', false)).toBe(true);
  expect(stayIsFree(block, '2031-06-05', '2031-06-10', false)).toBe(true);
  expect(stayIsFree(block, '2031-06-12', '2031-06-20', false)).toBe(false);
});
