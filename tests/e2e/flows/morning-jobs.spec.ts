import { test, expect } from '@playwright/test';
import { termsFrom, type PaymentTerms } from '../../../lib/payments/terms';
import { replayPayments, replayPickupReminder } from '../fixtures/morningReplay';

// Morning jobs, day by day (Kevin 2026-12-29). The jobs (/api/cron/payments at 07:00 UTC,
// /api/cron/pickup-reminders at 08:00 UTC) skip the demo companies and need the cron secret, so
// this replays their real rules (planMorningPayments, pickupReminderDue: the same functions the jobs
// call) for every morning from booking to pickup and checks exactly what goes out on which day.
// Pure: no database, no e-mail.

const terms = (patch: Partial<PaymentTerms> = {}): PaymentTerms => ({ ...termsFrom({ payments_enabled: true }), ...patch });
// 50% first payment (3 days to pay), balance 30 days before pickup, €800 deposit by transfer due 7 days before.
const withDeposit = terms({ balanceDueDays: 30, depositMethod: 'transfer', depositAmount: 800, depositDueDays: 7 });
const firstPaid = [{ kind: 'first' as const, amount: 500, status: 'paid' }];
const base = { total: 1000, bookedOn: '2027-01-01', pickup: '2027-06-01', depositAmount: 800 };

test('payments: balance once on its day, deposit once on its own day, nothing else', () => {
  const { sent, managerDays } = replayPayments({ ...base, terms: withDeposit, existing: firstPaid });
  expect(sent).toEqual([
    { day: '2027-05-02', kinds: ['balance'], due: ['2027-05-02'] },  // 30 days before pickup
    { day: '2027-05-22', kinds: ['deposit'], due: ['2027-05-25'] },  // 3 days before it is due (7 before pickup)
  ]);
  expect(managerDays).toEqual([]);
  // The guest paying straight away changes nothing: still one e-mail each.
  expect(replayPayments({ ...base, terms: withDeposit, existing: firstPaid, payOnRequest: true }).sent).toHaveLength(2);
});

test('payments: balance and deposit on the same morning share one e-mail', () => {
  const close = terms({ balanceDueDays: 10, depositMethod: 'transfer', depositAmount: 800, depositDueDays: 7 });
  expect(replayPayments({ ...base, terms: close, existing: firstPaid }).sent)
    .toEqual([{ day: '2027-05-22', kinds: ['balance', 'deposit'], due: ['2027-05-22', '2027-05-25'] }]);
});

test('payments: an unpaid first payment holds the balance and the deposit', () => {
  const unpaid = [{ kind: 'first' as const, amount: 500, status: 'requested' }];
  const { sent, managerDays } = replayPayments({ ...base, terms: withDeposit, existing: unpaid });
  expect(sent).toEqual([]); // Kevin 2026-12-29: the deposit waits for the first payment too
  expect(managerDays[0]).toBe('2027-05-02'); // from the balance day on, the manager is told every morning
  expect(managerDays.at(-1)).toBe('2027-06-01');
  // Paid late (after both days): balance and deposit go together the next morning.
  expect(replayPayments({ ...base, terms: withDeposit, existing: unpaid, payFirstOn: '2027-05-24' }).sent)
    .toEqual([{ day: '2027-05-24', kinds: ['balance', 'deposit'], due: ['2027-05-24', '2027-05-25'] }]);
  // Paid between the balance day and the deposit day: each on its own day as usual.
  expect(replayPayments({ ...base, terms: withDeposit, existing: unpaid, payFirstOn: '2027-05-10' }).sent).toEqual([
    { day: '2027-05-10', kinds: ['balance'], due: ['2027-05-10'] },
    { day: '2027-05-22', kinds: ['deposit'], due: ['2027-05-25'] },
  ]);
  // A part-paid first payment still holds them.
  expect(replayPayments({ ...base, terms: withDeposit, existing: [{ kind: 'first', amount: 500, status: 'partly_paid' }] }).sent).toEqual([]);
});

test('payments: nothing automatic when switched off, for a free stay, or before the manager starts', () => {
  expect(replayPayments({ ...base, terms: { ...withDeposit, autoBalance: false }, existing: firstPaid })).toEqual({ sent: [], managerDays: [] });
  expect(replayPayments({ ...base, terms: { ...withDeposit, ownInvoice: true }, existing: firstPaid }).sent).toEqual([]);
  expect(replayPayments({ ...base, terms: withDeposit, existing: firstPaid, freeStay: true }).sent).toEqual([]);
  expect(replayPayments({ ...base, terms: withDeposit, existing: [] }).sent).toEqual([]); // the manager sends the first request
  // No deposit by transfer: only the balance.
  expect(replayPayments({ ...base, terms: terms(), existing: firstPaid }).sent).toEqual([{ day: '2027-05-02', kinds: ['balance'], due: ['2027-05-02'] }]);
});

test('payments: dates hold across the clock changes', () => {
  // Pickup 5 April 2027: balance (30 days) and deposit request fall around the spring change (28 March).
  expect(replayPayments({ ...base, pickup: '2027-04-05', terms: withDeposit, existing: firstPaid }).sent).toEqual([
    { day: '2027-03-06', kinds: ['balance'], due: ['2027-03-06'] },
    { day: '2027-03-26', kinds: ['deposit'], due: ['2027-03-29'] },
  ]);
  // Pickup 3 November 2027: deposit due across the autumn change (31 October).
  expect(replayPayments({ ...base, bookedOn: '2027-06-01', pickup: '2027-11-03', terms: withDeposit, existing: firstPaid }).sent).toEqual([
    { day: '2027-10-04', kinds: ['balance'], due: ['2027-10-04'] },
    { day: '2027-10-24', kinds: ['deposit'], due: ['2027-10-27'] },
  ]);
});

test('pickup reminder: exactly one e-mail, 3 days before; not for fresh or unconfirmed bookings', () => {
  expect(replayPickupReminder({ bookedAt: '2027-01-01T10:00:00Z', pickup: '2027-06-01', days: 3 })).toEqual(['2027-05-29']);
  // Booked 2 days before pickup: the confirmation e-mail had the links; the next morning is < 24 h later.
  expect(replayPickupReminder({ bookedAt: '2027-05-30T10:00:00Z', pickup: '2027-06-01', days: 3 })).toEqual([]);
  // Booked 3 days before, early morning: the next morning is > 24 h later, so it goes then.
  expect(replayPickupReminder({ bookedAt: '2027-05-29T06:00:00Z', pickup: '2027-06-01', days: 3 })).toEqual(['2027-05-30']);
  expect(replayPickupReminder({ bookedAt: '2027-01-01T10:00:00Z', pickup: '2027-06-01', days: 3, status: 'tentative' })).toEqual([]);
  // Across the spring clock change: still 3 days before.
  expect(replayPickupReminder({ bookedAt: '2027-01-01T10:00:00Z', pickup: '2027-03-29', days: 3 })).toEqual(['2027-03-26']);
});
