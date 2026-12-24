// Staff availability (migration 177): blocks of time a staff member can't work.
// Whole days or part days (morning, afternoon, from–to hours). Pending blocks wait for a manager
// when the company asks for approval; declined and cancelled blocks don't count.

export type TimeOffPart = 'full' | 'morning' | 'afternoon' | 'hours'
export type TimeOffStatus = 'pending' | 'approved' | 'declined' | 'cancelled'
export const TIME_OFF_PARTS: TimeOffPart[] = ['full', 'morning', 'afternoon', 'hours']

export interface TimeOff {
  id: string
  company_id: string
  profile_id: string
  start_date: string
  end_date: string
  part: TimeOffPart
  start_time: string | null
  end_time: string | null
  note: string | null
  status: TimeOffStatus
  decided_at: string | null
  decline_reason: string | null
  created_at: string
}

export const TIME_OFF_COLS = 'id, company_id, profile_id, start_date, end_date, part, start_time, end_time, note, status, decided_at, decline_reason, created_at'

/** Does this block count (approved, or waiting for approval)? */
export const counts = (b: Pick<TimeOff, 'status'>) => b.status === 'approved' || b.status === 'pending'

/** Blocks that count on this date (YYYY-MM-DD). */
export function blocksOn<T extends Pick<TimeOff, 'start_date' | 'end_date' | 'status'>>(blocks: T[], date: string): T[] {
  return blocks.filter((b) => counts(b) && b.start_date <= date && date <= b.end_date)
}

/** One state per day: off (whole day approved), part (part day approved), pending (waiting), free. */
export type DayState = 'off' | 'part' | 'pending' | 'free'
export function dayState(blocks: Pick<TimeOff, 'start_date' | 'end_date' | 'status' | 'part'>[], date: string): DayState {
  const on = blocksOn(blocks, date)
  if (on.some((b) => b.status === 'approved' && b.part === 'full')) return 'off'
  if (on.some((b) => b.status === 'approved')) return 'part'
  if (on.length) return 'pending'
  return 'free'
}

/** Every date of a month (month0 = 0..11), as YYYY-MM-DD. */
export function monthDays(year: number, month0: number): string[] {
  const n = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate()
  return Array.from({ length: n }, (_, i) => new Date(Date.UTC(year, month0, i + 1)).toISOString().slice(0, 10))
}

/** HH:MM from a Postgres time (HH:MM:SS). */
export const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '')

/** Kevin 2026-12-24: availability is for people who do the jobs. Admins and managers have none,
 *  unless they are also ticked for cleaning or mechanical work. */
export function needsAvailability(p: { role?: string | null; can_manage?: boolean | null; can_clean?: boolean | null; can_mechanical?: boolean | null }): boolean {
  const manager = p.role === 'admin' || p.can_manage === true
  return !manager || p.can_clean === true || p.can_mechanical === true
}
