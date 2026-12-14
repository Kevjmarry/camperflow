// Free stay (migration 179): a friends & family booking with no deposit asked for has no deposit
// step on the handover and return checklists (Kevin 2026-12-14). With "Ask for the deposit anyway"
// on, or on any paid booking, the deposit step stays as it was.

export function noDepositNeeded(booking: { free_stay?: boolean | null; free_stay_deposit?: boolean | null } | null | undefined): boolean {
  return !!booking?.free_stay && !booking?.free_stay_deposit
}
