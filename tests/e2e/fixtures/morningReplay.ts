import { planMorningPayments, type PaymentTerms, type ExistingPayment, type PaymentKind } from '../../../lib/payments/terms';
import { pickupReminderDue } from '../../../lib/booking/pickupReminder';

// Day-by-day replay of the morning jobs (Kevin 2026-12-29): runs the jobs' real rules for every
// morning from the day after booking to pickup and records what would be sent on which day.

const DAY = 86_400_000;
export const addDay = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);

export interface Sent { day: string; kinds: PaymentKind[]; due: string[] }

export function replayPayments(i: {
  terms: PaymentTerms; total: number; bookedOn: string; pickup: string; existing: ExistingPayment[];
  depositAmount?: number | null; freeStay?: boolean; payOnRequest?: boolean;
  /** The guest pays the open first payment on this day (before that morning's run). */
  payFirstOn?: string;
}): { sent: Sent[]; managerDays: string[] } {
  const existing = i.existing.map((p) => ({ ...p }));
  const sent: Sent[] = [];
  const managerDays: string[] = [];
  for (let day = addDay(i.bookedOn, 1); day <= i.pickup; day = addDay(day, 1)) {
    if (day === i.payFirstOn) for (const p of existing) if (p.kind === 'first' || p.kind === 'full') p.status = 'paid';
    const plan = planMorningPayments({ terms: i.terms, total: i.total, today: day, pickup: i.pickup, existing, depositAmount: i.depositAmount ?? null, freeStay: i.freeStay });
    if (plan.decision === 'manager') managerDays.push(day);
    const all = [...plan.balance, ...plan.deposit];
    if (!all.length) continue;
    for (const p of all) existing.push({ kind: p.kind, amount: p.amount, status: i.payOnRequest ? 'paid' : 'requested' });
    sent.push({ day, kinds: all.map((p) => p.kind), due: all.map((p) => p.dueDate) });
  }
  return { sent, managerDays };
}

/** Mornings on which the pickup reminder e-mail would go out (the job claims it, so it stops after one). */
export function replayPickupReminder(i: { bookedAt: string; pickup: string; days: number; status?: string }): string[] {
  const out: string[] = [];
  let sentAt: string | null = null;
  for (let day = i.bookedAt.slice(0, 10); day <= i.pickup; day = addDay(day, 1)) {
    const now = Date.parse(`${day}T07:00:00Z`); // the job runs at 07:00 UTC
    if (pickupReminderDue({ today: day, pickupDate: i.pickup, days: i.days, status: i.status ?? 'confirmed', sentAt, createdAt: i.bookedAt, now })) {
      out.push(day); sentAt = new Date(now).toISOString();
    }
  }
  return out;
}
